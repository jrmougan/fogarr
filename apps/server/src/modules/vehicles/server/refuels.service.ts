import { averageConsumption, averageCostPer100Km, combinedCostPer100Km, segmentConsumption, type ConsumptionSegment } from "@fogarr/module-vehicles/domain/consumption";
import { amountFor, amountsMatch, completeAmounts, energiesFor, quantityFor, unitPriceFor, type RefuelAmounts } from "@fogarr/module-vehicles/domain/energy";
import {
  MAX_ATTACHMENTS,
  MAX_QUANTITY_MILLI,
  MAX_UNIT_PRICE_MILLIS,
  VEHICLE_ENERGY_KINDS,
  type Refuel,
  type VehicleChargeKind,
  type VehicleEnergyKind,
  type VehicleWarning,
} from "@fogarr/module-vehicles/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { entityRefKey } from "@fogarr/core/kernel";
import { link, listFor, listForMany } from "@/core/attachments";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { releaseAttachments, setAttachments } from "./attachment-links";
import { canManageLog, lockVehicle, readVehicle, refOf, requireManageLog, sourceOf, writableVehicle, type VehicleRow } from "./common";
import { loadEnergyLogs, segmentView } from "./consumption";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost } from "./cost-link";
import { energyNotAllowed, invalid, isUniqueViolation, notFound, refuelAmountsMismatch, sectionDisabled, vehicleArchived } from "./errors";
import { clientCreation, idReused, pastDay } from "./log-input";
import { setDerivedReading } from "./odometer-store";
import { refreshVehicle } from "./refresh";
import { readSettings } from "./read-settings";

// Repostajes, recargas y consumo (RF-VEH-08 a RF-VEH-10).

const refuelQuery = (db: TenantDb) => db.selectFrom("vehicles_refuel").selectAll();
type RefuelRow = Awaited<ReturnType<ReturnType<typeof refuelQuery>["executeTakeFirstOrThrow"]>>;

async function findRefuel(db: TenantDb, vehicleId: string, refuelId: string): Promise<RefuelRow> {
  const row = await refuelQuery(db).where("id", "=", refuelId).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Repostaje");
  return row;
}
/** Con el vehículo ya bloqueado: la copia del importe la cambia también la entrega de `core.cost.updated`. */
async function lockRefuel(tx: TenantDb, vehicleId: string, refuelId: string): Promise<RefuelRow> {
  const row = await refuelQuery(tx).where("id", "=", refuelId).where("vehicleId", "=", vehicleId).forUpdate().executeTakeFirst();
  if (!row) throw notFound("Repostaje");
  return row;
}

// ---------------------------------------------------------------------------------------
// Lecturas

async function toRefuels(ctx: HouseholdContext, vehicle: Pick<VehicleRow, "id" | "archivedAt">, rows: readonly RefuelRow[]): Promise<(row: RefuelRow) => Refuel> {
  const [logs, receipts] = await Promise.all([loadEnergyLogs(ctx.db, vehicle.id), listForMany(ctx, rows.map((row) => refOf("refuel", row.id)), "receipt")]);
  const segments = new Map(logs.flatMap((log) => log.segments.map((segment) => [segment.refuelId, segment] as const)));
  return (row) => {
    const segment = segments.get(row.id);
    const editable = vehicle.archivedAt === null && canManageLog(ctx, row);
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      refuelDate: row.refuelDate,
      energyKind: row.energyKind,
      quantityMilli: row.quantityMilli,
      amountCents: row.amountCents,
      unitPriceMillis: row.unitPriceMillis,
      odometerKm: row.odometerKm,
      isFullTank: row.isFullTank,
      missedPrevious: row.missedPrevious,
      chargeKind: row.chargeKind,
      station: row.station,
      notes: row.notes,
      receiptAttachmentIds: (receipts.get(entityRefKey(refOf("refuel", row.id))) ?? []).map((attachment) => attachment.id),
      segment: segment ? segmentView(segment) : null,
      createdByMemberId: row.createdByMemberId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canUpdate: editable,
      canDelete: editable,
    };
  };
}

async function refuelView(ctx: HouseholdContext, db: TenantDb, vehicleId: string, refuelId: string): Promise<Refuel> {
  const inside = { ...ctx, db };
  const vehicle = await readVehicle(inside, vehicleId);
  const row = await findRefuel(db, vehicleId, refuelId);
  return (await toRefuels(inside, vehicle, [row]))(row);
}

export async function listRefuels(ctx: HouseholdContext, input: PageQuery & { householdId?: string; vehicleId: string; energyKind?: VehicleEnergyKind | undefined }, _t: Translate): Promise<Out["refuels"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  let query = refuelQuery(ctx.db).where("vehicleId", "=", vehicle.id);
  if (input.energyKind !== undefined) query = query.where("energyKind", "=", input.energyKind);
  const rows = await keysetPage(query, {
    table: "vehicles_refuel",
    orderBy: [
      { column: "refuelDate", direction: "desc" },
      { column: "createdAt", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();
  return toPage(rows, input, await toRefuels(ctx, vehicle, rows));
}

export async function getRefuel(ctx: HouseholdContext, input: In["refuels"]["get"], t: Translate): Promise<Out["refuels"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const refuel = await refuelView(ctx, ctx.db, input.vehicleId, input.refuelId);
  return { ...refuel, cost: await costForDetail(ctx, "refuel", refuel.id, t), warnings: [] };
}

// ---------------------------------------------------------------------------------------
// Importes

type Amounts = Pick<RefuelRow, "quantityMilli" | "unitPriceMillis" | "amountCents">;

/** Comprueba lo que se ha enviado o calculado; un valor calculado también tiene que caber. */
function validAmounts(values: RefuelAmounts): Amounts {
  const { quantityMilli, unitPriceMillis, amountCents } = values;
  if (quantityMilli === null || quantityMilli < 1 || quantityMilli > MAX_QUANTITY_MILLI) throw invalid("quantityMilli", "Falta la cantidad, o el precio y el importe que la den");
  if (unitPriceMillis !== null && unitPriceMillis > MAX_UNIT_PRICE_MILLIS) throw refuelAmountsMismatch();
  return { quantityMilli, unitPriceMillis, amountCents };
}

function newAmounts(input: In["refuels"]["create"]): Amounts {
  const { quantityMilli = null, unitPriceMillis = null, amountCents = null } = input;
  if (quantityMilli !== null && unitPriceMillis !== null && amountCents !== null && !amountsMatch({ quantityMilli, unitPriceMillis, amountCents })) throw refuelAmountsMismatch();
  return validAmounts(completeAmounts({ quantityMilli, unitPriceMillis, amountCents }));
}

/**
 * Con dos de los tres valores se calcula el otro. Con uno solo, manda la cantidad guardada: al cambiar
 * la cantidad o el importe se rehace el precio, y al cambiar el precio, el importe. Reenviar lo que ya
 * había no toca nada, aunque el precio guardado esté redondeado.
 */
function changedAmounts(row: RefuelRow, input: In["refuels"]["update"]): Amounts {
  const { quantityMilli: quantity, unitPriceMillis: price, amountCents: amount } = input;
  const differs = (["quantityMilli", "unitPriceMillis", "amountCents"] as const).some((key) => input[key] !== undefined && input[key] !== row[key]);
  if (!differs) return row;
  if (amount === null) return validAmounts({ quantityMilli: quantity ?? row.quantityMilli, unitPriceMillis: price ?? null, amountCents: null });
  if (price === undefined || price === null) {
    const next = { quantityMilli: quantity ?? row.quantityMilli, amountCents: amount ?? row.amountCents };
    return validAmounts({ ...next, unitPriceMillis: next.amountCents === null ? (price === null ? null : row.unitPriceMillis) : unitPriceFor(next.quantityMilli, next.amountCents) });
  }
  if (amount === undefined) {
    const quantityMilli = quantity ?? row.quantityMilli;
    return validAmounts({ quantityMilli, unitPriceMillis: price, amountCents: amountFor(quantityMilli, price) });
  }
  if (quantity === undefined) return validAmounts({ quantityMilli: quantityFor(amount, price), unitPriceMillis: price, amountCents: amount });
  if (!amountsMatch({ quantityMilli: quantity, unitPriceMillis: price, amountCents: amount })) throw refuelAmountsMismatch();
  return validAmounts({ quantityMilli: quantity, unitPriceMillis: price, amountCents: amount });
}

function validChargeKind(energyKind: VehicleEnergyKind, chargeKind: VehicleChargeKind | null | undefined): VehicleChargeKind | null {
  if (chargeKind && energyKind !== "ELECTRICITY") throw invalid("chargeKind", "Solo lo lleva una recarga eléctrica");
  return chargeKind ?? null;
}

const describe = (vehicle: Pick<VehicleRow, "name">, energyKind: VehicleEnergyKind, t: Translate) => t(energyKind === "ELECTRICITY" ? "vehicles.cost.charge" : "vehicles.cost.refuel", { vehicle: vehicle.name });

/** «Añadir a Gastos» sin decirlo: lo de casa ya está en la factura de la luz (RF-VEH-12 b). */
async function expenseByDefault(tx: TenantDb, chargeKind: VehicleChargeKind | null): Promise<boolean> {
  const { createExpenseByDefault } = await readSettings(tx);
  return chargeKind === "HOME" ? createExpenseByDefault.homeCharge : createExpenseByDefault.refuel;
}

// ---------------------------------------------------------------------------------------
// Escrituras

const announce = (ctx: HouseholdContext, tx: TenantDb, event: "updated" | "deleted", vehicle: VehicleRow, refuelId: string) =>
  emit(ctx, `vehicles.refuel.${event}`, { vehicleId: vehicle.id, refuelId }, { tx, ref: refOf("refuel", refuelId), summaryParams: { vehicle: vehicle.name } });

/** El ticket que llega después que su gasto se enlaza también a él (RF-VEH-09 a y b); el núcleo solo lo hace al crearlo. */
async function shareReceipts(ctx: HouseholdContext, tx: TenantDb, refuelId: string): Promise<void> {
  const cost = await tx.selectFrom("core_cost").select(["status", "providerModule", "providerRefId"]).where("sourceModule", "=", "vehicles").where("sourceType", "=", "refuel").where("sourceId", "=", refuelId).executeTakeFirst();
  if (cost?.status !== "LINKED" || cost.providerModule !== "expenses" || cost.providerRefId === null || !ctx.canAccessModule("expenses")) return;
  const inside = { ...ctx, db: tx };
  for (const { id } of await listFor(inside, refOf("refuel", refuelId), "receipt")) {
    await link(inside, id, { moduleId: "expenses", entityType: "expense", entityId: cost.providerRefId }, "receipt");
  }
}

/**
 * Apunta un repostaje o una recarga con su lectura, su ticket y su coste. Con `id` de cliente, repetir
 * la misma alta devuelve el que ya hay, aunque el vehículo se haya archivado después; con otra entrada,
 * 409 (RF-VEH-08 e). `options.id` es el que MCP deriva de su `idempotencyKey`.
 */
export async function createRefuel(ctx: HouseholdContext, input: In["refuels"]["create"], t: Translate, options: { id?: string | undefined } = {}): Promise<Out["refuels"]["create"]> {
  requirePermission(ctx, "vehicles.log.create");
  const creation = clientCreation(input, options.id);
  const { id } = creation;
  const existing = async (): Promise<Out["refuels"]["create"] | null> => {
    if (creation.hash === null) return null;
    const row = await ctx.db.selectFrom("vehicles_refuel").select(["vehicleId", "clientInputHash"]).where("id", "=", id).executeTakeFirst();
    if (!row) return null;
    if (row.clientInputHash !== creation.hash) throw idReused();
    return { ...(await refuelView(ctx, ctx.db, row.vehicleId, id)), warnings: [], expenseNotCreated: null };
  };
  const repeated = await existing();
  if (repeated) return repeated;
  const refuelDate = pastDay(ctx, input.refuelDate, "refuelDate");
  const amounts = newAmounts(input);
  try {
    return await ctx.db.transaction(async (tx) => {
      const vehicle = await writableVehicle(tx, input.vehicleId, "tracksEnergy");
      const allowed = energiesFor(vehicle.fuelType);
      const energyKind = input.energyKind ?? allowed[0];
      if (energyKind === undefined || !allowed.includes(energyKind)) throw energyNotAllowed();
      const chargeKind = validChargeKind(energyKind, input.chargeKind);
      const odometerKm = input.odometerKm ?? null;
      if (odometerKm !== null && !vehicle.tracksOdometer) throw sectionDisabled();
      await tx
        .insertInto("vehicles_refuel")
        .values({
          id,
          vehicleId: vehicle.id,
          refuelDate,
          energyKind,
          ...amounts,
          odometerKm,
          isFullTank: input.isFullTank ?? true,
          missedPrevious: input.missedPrevious ?? false,
          chargeKind,
          station: input.station ?? null,
          notes: input.notes ?? null,
          clientInputHash: creation.hash,
          createdByMemberId: ctx.member.id,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .execute();
      await setAttachments(ctx, tx, refOf("refuel", id), { receipt: input.receiptAttachmentIds });
      const source = sourceOf(ctx, tx);
      const warnings = await setDerivedReading(source, vehicle.id, { sourceType: "refuel", sourceId: id, source: "REFUEL", date: refuelDate, km: odometerKm });
      const cost = await syncCost(
        ctx,
        tx,
        { entity: "refuel", id, vehicleId: vehicle.id, before: null, amountCents: amounts.amountCents, date: refuelDate, description: describe(vehicle, energyKind, t), options: input.cost, createExpenseByDefault: await expenseByDefault(tx, chargeKind) },
        t,
      );
      await emit(ctx, "vehicles.refuel.recorded", { vehicleId: vehicle.id, refuelId: id, energyKind, quantityMilli: amounts.quantityMilli }, { tx, ref: refOf("refuel", id), summaryParams: { vehicle: vehicle.name } });
      await refreshVehicle(source, vehicle.id);
      return { ...(await refuelView(ctx, tx, vehicle.id, id)), warnings, expenseNotCreated: cost?.warning?.reason ?? null };
    });
  } catch (error) {
    // Dos envíos a la vez: el segundo espera al vehículo y choca con la clave primaria.
    if (!isUniqueViolation(error, "vehicles_refuel_pkey")) throw error;
    const winner = await existing();
    if (winner) return winner;
    throw idReused();
  }
}

/** Cambia lo enviado. Si su gasto no admite el cambio, `COST_LOCKED_*` y no se guarda nada (RF-VEH-39 c). */
export async function updateRefuel(ctx: HouseholdContext, input: In["refuels"]["update"], t: Translate): Promise<Out["refuels"]["update"]> {
  requirePermission(ctx, "vehicles.log.manageOwn");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await lockRefuel(tx, vehicle.id, input.refuelId);
    requireManageLog(ctx, row);
    const energyKind = input.energyKind ?? row.energyKind;
    if (energyKind !== row.energyKind && !energiesFor(vehicle.fuelType).includes(energyKind)) throw energyNotAllowed();
    const odometerKm = input.odometerKm === undefined ? row.odometerKm : input.odometerKm;
    if (odometerKm !== null && odometerKm !== row.odometerKm && !vehicle.tracksOdometer) throw sectionDisabled();
    const { quantityMilli, unitPriceMillis, amountCents } = changedAmounts(row, input);
    const wanted = {
      refuelDate: input.refuelDate === undefined ? row.refuelDate : pastDay(ctx, input.refuelDate, "refuelDate"),
      energyKind,
      quantityMilli,
      unitPriceMillis,
      amountCents,
      odometerKm,
      isFullTank: input.isFullTank ?? row.isFullTank,
      missedPrevious: input.missedPrevious ?? row.missedPrevious,
      // Al pasar a otra energía deja de tener sentido: se quita sin que haya que decirlo.
      chargeKind: validChargeKind(energyKind, input.chargeKind === undefined ? (energyKind === "ELECTRICITY" ? row.chargeKind : null) : input.chargeKind),
      station: input.station === undefined ? row.station : input.station,
      notes: input.notes === undefined ? row.notes : input.notes,
    };
    let touched = (Object.keys(wanted) as Array<keyof typeof wanted>).some((key) => wanted[key] !== row[key]);
    if (touched) await tx.updateTable("vehicles_refuel").set(wanted).where("id", "=", row.id).execute();
    const receipts = await setAttachments(ctx, tx, refOf("refuel", row.id), { receipt: input.receiptAttachmentIds });
    const source = sourceOf(ctx, tx);
    const warnings: VehicleWarning[] = await setDerivedReading(source, vehicle.id, { sourceType: "refuel", sourceId: row.id, source: "REFUEL", date: wanted.refuelDate, km: odometerKm });
    const written = await syncCost(
      ctx,
      tx,
      {
        entity: "refuel",
        id: row.id,
        vehicleId: vehicle.id,
        before: { amountCents: row.amountCents, date: row.refuelDate, description: describe(vehicle, row.energyKind, t) },
        amountCents,
        date: wanted.refuelDate,
        description: describe(vehicle, energyKind, t),
        options: input.cost,
        createExpenseByDefault: await expenseByDefault(tx, wanted.chargeKind),
      },
      t,
    );
    if (receipts) await shareReceipts(ctx, tx, row.id);
    touched ||= receipts || written !== null;
    if (touched) {
      await tx.updateTable("vehicles_refuel").set({ updatedAt: ctx.now }).where("id", "=", row.id).execute();
      await announce(ctx, tx, "updated", vehicle, row.id);
      await refreshVehicle(source, vehicle.id);
    }
    const inside = { ...ctx, db: tx };
    return { ...(await refuelView(ctx, tx, vehicle.id, row.id)), cost: await costForDetail(inside, "refuel", row.id, t, written), warnings };
  });
}

/** Borra un repostaje con su lectura, su coste y, salvo que se pida conservarlo, su gasto. */
export async function removeRefuel(ctx: HouseholdContext, input: { householdId?: string; vehicleId: string; refuelId: string; deleteExpense?: boolean | undefined }, _t: Translate): Promise<Out["refuels"]["remove"]> {
  requirePermission(ctx, "vehicles.log.manageOwn");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await lockRefuel(tx, vehicle.id, input.refuelId);
    requireManageLog(ctx, row);
    const source = sourceOf(ctx, tx);
    await dropCost(ctx, tx, "refuel", row.id, input.deleteExpense);
    await releaseAttachments(ctx, tx, [refOf("refuel", row.id)]);
    await setDerivedReading(source, vehicle.id, { sourceType: "refuel", sourceId: row.id, source: "REFUEL", date: row.refuelDate, km: null });
    await tx.deleteFrom("vehicles_refuel").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, refOf("refuel", row.id), { tx });
    await announce(ctx, tx, "deleted", vehicle, row.id);
    await refreshVehicle(source, vehicle.id);
  });
  return { id: input.refuelId, deleted: true };
}

/** Enlaza un ticket ya subido, también a su gasto. Repetirlo no hace nada, ni con el vehículo ya archivado. */
export async function addRefuelAttachment(ctx: HouseholdContext, input: In["refuels"]["addAttachment"], _t: Translate): Promise<Out["refuels"]["addAttachment"]> {
  requirePermission(ctx, "vehicles.log.manageOwn");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await lockVehicle(tx, input.vehicleId);
    const row = await lockRefuel(tx, vehicle.id, input.refuelId);
    requireManageLog(ctx, row);
    const inside = { ...ctx, db: tx };
    const ref = refOf("refuel", row.id);
    const linked = await listFor(inside, ref, "receipt");
    if (!linked.some((attachment) => attachment.id === input.attachmentId)) {
      if (vehicle.archivedAt !== null) throw vehicleArchived();
      if (linked.length >= MAX_ATTACHMENTS) throw invalid("attachmentId", "El repostaje ya tiene demasiados adjuntos");
      await link(inside, input.attachmentId, ref, "receipt");
      await shareReceipts(ctx, tx, row.id);
      await tx.updateTable("vehicles_refuel").set({ updatedAt: ctx.now }).where("id", "=", row.id).execute();
      await announce(ctx, tx, "updated", vehicle, row.id);
    }
    return refuelView(ctx, tx, vehicle.id, row.id);
  });
}

// ---------------------------------------------------------------------------------------
// Consumo

const extreme = (segments: readonly ConsumptionSegment[], pick: (...values: number[]) => number) => (segments.length === 0 ? null : pick(...segments.map(segmentConsumption)));

/** Consumo por energía (RF-VEH-10). El periodo elige los tramos por el día en que se CIERRAN. */
export async function getConsumption(ctx: HouseholdContext, input: In["consumption"]["get"], _t: Translate): Promise<Out["consumption"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const { id: vehicleId } = await readVehicle(ctx, input.vehicleId);
  const { from = null, to = null } = input;
  if (from !== null && to !== null && from > to) throw invalid("to", "El periodo termina antes de empezar");
  const within = ({ date }: { date: string }) => (from === null || date >= from) && (to === null || date <= to);
  const logs = (await loadEnergyLogs(ctx.db, vehicleId))
    .map((log) => ({ energyKind: log.energyKind, refuels: log.refuels.filter(within), segments: log.segments.filter(within) }))
    .filter((log) => log.refuels.length > 0)
    .sort((a, b) => VEHICLE_ENERGY_KINDS.indexOf(a.energyKind) - VEHICLE_ENERGY_KINDS.indexOf(b.energyKind));

  const months = new Map<string, number>();
  for (const { date, amountCents } of logs.flatMap((log) => log.refuels)) {
    if (amountCents !== null) months.set(date.slice(0, 7), (months.get(date.slice(0, 7)) ?? 0) + amountCents);
  }
  return {
    from,
    to,
    energies: logs.map(({ energyKind, refuels, segments }) => {
      const last = segments.at(-1);
      const priced = refuels.filter((refuel) => refuel.amountCents !== null);
      const totalAmountCents = priced.reduce((sum, refuel) => sum + (refuel.amountCents ?? 0), 0);
      return {
        energyKind,
        segments: segments.map((segment) => ({ refuelId: segment.refuelId, date: segment.date, ...segmentView(segment) })),
        averageMilliPer100Km: averageConsumption(segments),
        lastMilliPer100Km: last ? segmentConsumption(last) : null,
        bestMilliPer100Km: extreme(segments, Math.min),
        worstMilliPer100Km: extreme(segments, Math.max),
        costCentsPer100Km: averageCostPer100Km(segments),
        totalQuantityMilli: refuels.reduce((sum, refuel) => sum + refuel.quantityMilli, 0),
        totalAmountCents,
        // Ponderado: lo pagado entre lo repostado con importe conocido.
        averageUnitPriceMillis: priced.length === 0 ? null : unitPriceFor(priced.reduce((sum, refuel) => sum + refuel.quantityMilli, 0), totalAmountCents),
      };
    }),
    combinedCostCentsPer100Km: combinedCostPer100Km(logs.map((log) => log.segments)),
    months: [...months].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, amountCents]) => ({ month, amountCents })),
    currency: ctx.household.currency,
  };
}
