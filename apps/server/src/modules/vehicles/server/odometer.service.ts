import { odometerScale, type OdometerScale } from "@fogarr/module-vehicles/domain/odometer-rules";
import type { OdometerReading, VehicleWarning } from "@fogarr/module-vehicles/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { canManageLog, readVehicle, requireManageLog, sourceOf, writableVehicle, type VehicleRow, type VehiclesSource } from "./common";
import type { In, Out } from "./contract-types";
import { invalid, isUniqueViolation, notFound, readingIsDerived } from "./errors";
import { clientCreation, idReused, pastDay, type ClientCreation } from "./log-input";
import { checkReading, emitReading, odometerPoints, readingQuery, type ReadingRow } from "./odometer-store";
import { refreshVehicle } from "./refresh";
import { PATHS } from "./resolvers";

// Lecturas del cuentakilómetros (RF-VEH-07 y RF-VEH-50). Las que salen de otro registro las escribe
// `setDerivedReading`; aquí, las que se apuntan a mano y los cambios de cuentakilómetros.

type Written = Out["odometerReadings"]["create"];

/** Un cambio de cuentakilómetros mueve todas las lecturas: lo toca solo quien puede tocar las de cualquiera. */
const canManageReading = (ctx: HouseholdContext, row: ReadingRow) => (row.source === "REPLACEMENT" ? ctx.can("vehicles.log.manage") : canManageLog(ctx, row));

function sourcePath(row: ReadingRow): string | null {
  if (row.sourceType === null || row.sourceId === null) return null;
  switch (row.sourceType) {
    case "refuel":
    case "serviceRecord":
    case "inspection":
      return PATHS[row.sourceType](row.vehicleId, row.sourceId);
    default:
      return PATHS.vehicle(row.vehicleId);
  }
}

function toReading(ctx: HouseholdContext, row: ReadingRow, scale: OdometerScale, vehicle: Pick<VehicleRow, "archivedAt">): OdometerReading {
  const editable = vehicle.archivedAt === null && row.sourceType === null && canManageReading(ctx, row);
  return {
    id: row.id,
    vehicleId: row.vehicleId,
    readingDate: row.readingDate,
    odometerKm: row.odometerKm,
    totalKm: scale.toTotal(row.odometerKm, row.readingDate),
    source: row.source,
    previousFinalKm: row.previousFinalKm,
    note: row.note,
    sourcePath: sourcePath(row),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: editable,
    canDelete: editable,
  };
}

async function readingView(ctx: HouseholdContext, db: TenantDb, vehicleId: string, readingId: string, warnings: VehicleWarning[]): Promise<Written> {
  const inside = { ...ctx, db };
  const [vehicle, row, points] = [await readVehicle(inside, vehicleId), await readingQuery(db).where("id", "=", readingId).executeTakeFirstOrThrow(), await odometerPoints(db, vehicleId)];
  return { ...toReading(ctx, row, odometerScale(points), vehicle), warnings };
}

export async function listReadings(ctx: HouseholdContext, input: PageQuery & { householdId?: string; vehicleId: string }, _t: Translate): Promise<Out["odometerReadings"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const [rows, points] = await Promise.all([
    keysetPage(readingQuery(ctx.db).where("vehicleId", "=", vehicle.id), {
      table: "vehicles_odometer_reading",
      orderBy: [
        { column: "readingDate", direction: "desc" },
        { column: "createdAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      query: input,
    }).execute(),
    odometerPoints(ctx.db, vehicle.id),
  ]);
  const scale = odometerScale(points);
  return toPage(rows, input, (row) => toReading(ctx, row, scale, vehicle));
}

/** Dos cambios el mismo día no dicen cuál fue antes: la cuenta acumulada sería ambigua. */
async function assertSingleReplacement(tx: TenantDb, vehicleId: string, readingDate: string): Promise<void> {
  const found = await tx.selectFrom("vehicles_odometer_reading").select("id").where("vehicleId", "=", vehicleId).where("source", "=", "REPLACEMENT").where("readingDate", "=", readingDate).limit(2).execute();
  if (found.length > 1) throw invalid("readingDate", "Ya hay un cambio de cuentakilómetros ese día");
}

type NewReading = Pick<ReadingRow, "readingDate" | "odometerKm"> & { note?: string | null | undefined; previousFinalKm?: number };

/** Inserta una lectura apuntada a mano (o un cambio de cuentakilómetros) y la comprueba, con el vehículo bloqueado. */
export async function insertReading(source: VehiclesSource, vehicleId: string, reading: NewReading, creation: ClientCreation = { id: createId(), hash: null }): Promise<VehicleWarning[]> {
  const { db: tx, now } = source;
  const { readingDate, odometerKm, previousFinalKm = null } = reading;
  const kind = previousFinalKm === null ? "MANUAL" : "REPLACEMENT";
  await tx
    .insertInto("vehicles_odometer_reading")
    .values({ id: creation.id, vehicleId, readingDate, odometerKm, previousFinalKm, source: kind, note: reading.note ?? null, clientInputHash: creation.hash, createdByMemberId: source.actor.memberId, createdAt: now, updatedAt: now })
    .execute();
  if (kind === "REPLACEMENT") await assertSingleReplacement(tx, vehicleId, readingDate);
  const warnings = await checkReading(tx, vehicleId, creation.id, { all: kind === "REPLACEMENT" });
  await emitReading(source, { id: creation.id, vehicleId, readingDate, odometerKm, source: kind });
  return warnings;
}

/**
 * Apunta una lectura (RF-VEH-07). Con `id` de cliente, repetir la misma alta devuelve la que ya hay,
 * aunque el vehículo se haya archivado después; con otra entrada, 409. `options.id` es el que MCP
 * deriva de su `idempotencyKey`.
 */
export async function createReading(ctx: HouseholdContext, input: In["odometerReadings"]["create"], _t: Translate, options: { id?: string | undefined } = {}): Promise<Written> {
  requirePermission(ctx, "vehicles.log.create");
  const creation = clientCreation(input, options.id);
  const existing = async (): Promise<Written | null> => {
    if (creation.hash === null) return null;
    const row = await readingQuery(ctx.db).where("id", "=", creation.id).executeTakeFirst();
    if (!row) return null;
    if (row.clientInputHash !== creation.hash) throw idReused();
    return readingView(ctx, ctx.db, row.vehicleId, row.id, []);
  };
  const repeated = await existing();
  if (repeated) return repeated;
  const readingDate = pastDay(ctx, input.readingDate, "readingDate");
  try {
    return await ctx.db.transaction(async (tx) => {
      const vehicle = await writableVehicle(tx, input.vehicleId, "tracksOdometer");
      const source = sourceOf(ctx, tx);
      const warnings = await insertReading(source, vehicle.id, { readingDate, odometerKm: input.odometerKm, note: input.note }, creation);
      await refreshVehicle(source, vehicle.id);
      return readingView(ctx, tx, vehicle.id, creation.id, warnings);
    });
  } catch (error) {
    // Dos envíos a la vez: el segundo espera al vehículo y choca con la clave primaria.
    if (!isUniqueViolation(error, "vehicles_odometer_reading_pkey")) throw error;
    const winner = await existing();
    if (winner) return winner;
    throw idReused();
  }
}

/** Cambio de cuentakilómetros (RF-VEH-50): la cuenta sigue desde lo último que marcó el anterior. */
export async function replaceOdometer(ctx: HouseholdContext, input: In["odometerReadings"]["replaceOdometer"], _t: Translate): Promise<Out["odometerReadings"]["replaceOdometer"]> {
  requirePermission(ctx, "vehicles.log.manage");
  const readingDate = pastDay(ctx, input.readingDate, "readingDate");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId, "tracksOdometer");
    const source = sourceOf(ctx, tx);
    const creation = { id: createId(), hash: null };
    const warnings = await insertReading(source, vehicle.id, { readingDate, odometerKm: input.odometerKm, previousFinalKm: input.previousFinalKm, note: input.note }, creation);
    await refreshVehicle(source, vehicle.id);
    return readingView(ctx, tx, vehicle.id, creation.id, warnings);
  });
}

/** La lectura, si es de ese vehículo y quien la toca puede; una derivada se cambia en su registro. */
async function editableReading(ctx: HouseholdContext, tx: TenantDb, vehicleId: string, readingId: string): Promise<ReadingRow> {
  const row = await readingQuery(tx).where("id", "=", readingId).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Lectura");
  if (row.source === "REPLACEMENT") requirePermission(ctx, "vehicles.log.manage");
  else if (row.sourceType === null) requireManageLog(ctx, row);
  if (row.sourceType !== null) throw readingIsDerived();
  return row;
}

export async function updateReading(ctx: HouseholdContext, input: In["odometerReadings"]["update"], _t: Translate): Promise<Out["odometerReadings"]["update"]> {
  requirePermission(ctx, "vehicles.log.manageOwn");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await editableReading(ctx, tx, vehicle.id, input.readingId);
    const replacement = row.source === "REPLACEMENT";
    if (input.previousFinalKm !== undefined && !replacement) throw invalid("previousFinalKm", "Solo lo lleva un cambio de cuentakilómetros");
    const next = {
      readingDate: input.readingDate === undefined ? row.readingDate : pastDay(ctx, input.readingDate, "readingDate"),
      odometerKm: input.odometerKm ?? row.odometerKm,
      previousFinalKm: input.previousFinalKm ?? row.previousFinalKm,
      note: input.note === undefined ? row.note : input.note,
    };
    const moved = next.readingDate !== row.readingDate || next.odometerKm !== row.odometerKm || next.previousFinalKm !== row.previousFinalKm;
    if (!moved && next.note === row.note) return readingView(ctx, tx, vehicle.id, row.id, []);
    await tx.updateTable("vehicles_odometer_reading").set({ ...next, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    let warnings: VehicleWarning[] = [];
    if (moved) {
      const source = sourceOf(ctx, tx);
      if (replacement) await assertSingleReplacement(tx, vehicle.id, next.readingDate);
      warnings = await checkReading(tx, vehicle.id, row.id, { all: replacement });
      await emitReading(source, { ...row, ...next });
      await refreshVehicle(source, vehicle.id);
    }
    return readingView(ctx, tx, vehicle.id, row.id, warnings);
  });
}

export async function removeReading(ctx: HouseholdContext, input: In["odometerReadings"]["remove"], _t: Translate): Promise<Out["odometerReadings"]["remove"]> {
  requirePermission(ctx, "vehicles.log.manageOwn");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await editableReading(ctx, tx, vehicle.id, input.readingId);
    await tx.deleteFrom("vehicles_odometer_reading").where("id", "=", row.id).execute();
    // Sin el cambio, las lecturas del cuentakilómetros nuevo pueden quedar por debajo de las del viejo.
    if (row.source === "REPLACEMENT") await checkReading(tx, vehicle.id, row.id, { all: true });
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
  });
  return { id: input.readingId, deleted: true };
}
