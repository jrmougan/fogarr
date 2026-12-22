import { countryProfile, type CountryProfile } from "@fogarr/module-vehicles/domain/country-profiles/index";
import { isFavorable, latestFavorable, pendingRecheck, recheckDeadline, type InspectionFacts } from "@fogarr/module-vehicles/domain/obligations";
import { daysBetween } from "@fogarr/module-vehicles/domain/odometer-rules";
import type { Inspection, VehicleInspectionResult, VehicleWarning } from "@fogarr/module-vehicles/domain/types";
import type { Cost, PageQuery } from "@fogarr/core/contract";
import { type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { assertContact } from "@/core/contacts";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { setAttachments } from "./attachment-links";
import { canDeleteRecord, canUpdateRecord, contactRefs, readVehicle, refOf, requireDeleteRecord, sourceOf, todayOf, writableVehicle, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost } from "./cost-link";
import { invalid, notFound, sectionDisabled } from "./errors";
import { setDerivedReading } from "./odometer-store";
import { attachmentIdsOf, changedFields, doneDay, revive, reviveInspection, unlinkAll, type RemoveOptions } from "./record-support";
import { recheckKey, refreshVehicle, REMINDER } from "./refresh";
import { readSettings } from "./read-settings";

// Inspecciones técnicas (RF-VEH-20 a RF-VEH-22) y la próxima fecha que dejan en la ficha.

const inspectionQuery = (db: TenantDb) => db.selectFrom("vehicles_inspection").selectAll();
type InspectionRow = Awaited<ReturnType<ReturnType<typeof inspectionQuery>["executeTakeFirstOrThrow"]>>;

const LATEST_FIRST = [
  { column: "inspectionDate", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

interface Facts extends InspectionFacts {
  validUntilDate: PlainDate | null;
  recheckByDate: PlainDate | null;
}
const factsOf = (db: TenantDb, vehicleId: string): Promise<Facts[]> =>
  db.selectFrom("vehicles_inspection").select(["id", "inspectionDate", "result", "validUntilDate", "recheckByDate", "createdAt"]).where("vehicleId", "=", vehicleId).orderBy("id").execute();

async function toInspections(ctx: HouseholdContext, vehicle: VehicleRow, rows: readonly InspectionRow[]): Promise<Inspection[]> {
  if (rows.length === 0) return [];
  const refs = rows.map((row) => refOf("inspection", row.id));
  const [contact, documents, facts] = await Promise.all([contactRefs(ctx, rows.map((row) => row.stationContactId)), attachmentIdsOf(ctx, refs, "document"), factsOf(ctx.db, vehicle.id)]);
  const pendingId = pendingRecheck(facts)?.id;
  const archived = vehicle.archivedAt !== null;
  return rows.map((row) => ({
    id: row.id,
    vehicleId: row.vehicleId,
    inspectionDate: row.inspectionDate,
    result: row.result,
    validUntilDate: row.validUntilDate,
    recheckByDate: row.recheckByDate,
    isPendingRecheck: row.id === pendingId,
    stationContactId: row.stationContactId,
    stationContact: contact(row.stationContactId),
    reportNumber: row.reportNumber,
    odometerKm: row.odometerKm,
    defects: row.defects,
    amountCents: row.amountCents,
    documentAttachmentIds: documents(refOf("inspection", row.id)),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: !archived && canUpdateRecord(ctx),
    canDelete: !archived && canDeleteRecord(ctx, row),
  }));
}

async function inspectionOf(db: TenantDb, vehicleId: string, id: string): Promise<InspectionRow> {
  const row = await inspectionQuery(db).where("id", "=", id).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Inspección");
  return row;
}

async function detail(ctx: HouseholdContext, vehicleId: string, id: string, t: Translate, written: Cost | null = null, warnings: VehicleWarning[] = []): Promise<Out["inspections"]["get"]> {
  const vehicle = await readVehicle(ctx, vehicleId);
  const [inspection] = await toInspections(ctx, vehicle, [await inspectionOf(ctx.db, vehicle.id, id)]);
  return { ...(inspection as Inspection), cost: await costForDetail(ctx, "inspection", id, t, written), warnings };
}

export async function listInspections(ctx: HouseholdContext, input: In["inspections"]["list"] & PageQuery, _t: Translate): Promise<Out["inspections"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const rows = await keysetPage(inspectionQuery(ctx.db).where("vehicleId", "=", vehicle.id), { table: "vehicles_inspection", orderBy: LATEST_FIRST, query: input }).execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toInspections(ctx, vehicle, page.items), nextCursor: page.nextCursor };
}

export async function getInspection(ctx: HouseholdContext, input: In["inspections"]["get"], t: Translate): Promise<Out["inspections"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  return detail(ctx, input.vehicleId, input.inspectionId, t);
}

/** La no favorable que falta por superar, para la ficha (RF-VEH-22). */
export async function loadPendingRecheck(ctx: HouseholdContext, vehicleId: string): Promise<Inspection | null> {
  const pending = pendingRecheck(await factsOf(ctx.db, vehicleId));
  if (!pending) return null;
  const [inspection] = await toInspections(ctx, await readVehicle(ctx, vehicleId), [await inspectionOf(ctx.db, vehicleId, pending.id)]);
  return inspection ?? null;
}

// ---------------------------------------------------------------------------------------
// Escritura

type Outcome = Pick<InspectionRow, "inspectionDate" | "result" | "validUntilDate" | "recheckByDate">;
interface OutcomeInput {
  result?: VehicleInspectionResult | undefined;
  validUntilDate?: PlainDate | null | undefined;
  recheckByDate?: PlainDate | null | undefined;
}

/**
 * Resultado y la fecha que le toca: «válida hasta» si es favorable; la de repetirla, si no. La que no
 * se envía la propone el perfil de país, y una propuesta sin corregir sigue a la fecha de inspección.
 */
function outcomeOf(ctx: HouseholdContext, vehicle: VehicleRow, profile: CountryProfile, input: OutcomeInput, inspectionDate: PlainDate, row: InspectionRow | null, previousValidUntil: PlainDate | null, others: readonly Facts[]): Outcome {
  const result = input.result ?? row?.result;
  if (result === undefined) throw invalid("result", "Falta el resultado");
  const favorable = isFavorable(result);
  if (favorable && input.recheckByDate) throw invalid("recheckByDate", "Una inspección favorable no hay que repetirla");
  if (!favorable && input.validUntilDate) throw invalid("validUntilDate", "Una inspección no favorable no tiene validez");
  const propose = (on: PlainDate): PlainDate | null =>
    favorable
      ? profile.suggestInspection({ type: vehicle.type, firstRegistrationDate: vehicle.firstRegistrationDate, lastInspectionDate: on, previousValidUntil, today: todayOf(ctx) })
      : profile.recheckMonths === null
        ? null
        : recheckDeadline(on, profile.recheckMonths, pendingRecheck(others.filter((other) => other.inspectionDate <= on))?.recheckByDate ?? null);
  const sent = favorable ? input.validUntilDate : input.recheckByDate;
  const stored = favorable ? row?.validUntilDate : row?.recheckByDate;
  const kept = row !== null && isFavorable(row.result) === favorable && stored !== undefined && stored !== propose(row.inspectionDate);
  const date = sent !== undefined ? sent : kept ? stored : propose(inspectionDate);
  if (date !== null && date < inspectionDate) throw invalid(favorable ? "validUntilDate" : "recheckByDate", "La fecha es anterior a la inspección");
  return { inspectionDate, result, validUntilDate: favorable ? date : null, recheckByDate: favorable ? null : date };
}

/** Hasta cuándo valía la favorable anterior a ésta. */
async function validBefore(tx: TenantDb, row: InspectionRow): Promise<PlainDate | null> {
  const previous = await tx
    .selectFrom("vehicles_inspection")
    .select("validUntilDate")
    .where("vehicleId", "=", row.vehicleId)
    .where("inspectionDate", "<", row.inspectionDate)
    .where("validUntilDate", "is not", null)
    .orderBy("inspectionDate", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  return previous?.validUntilDate ?? null;
}

/** Pasarla con más antelación no da por cumplida una fecha de la ficha (solo si no se sabe la nueva). */
const EARLY_DAYS = 180;

/** La fecha que dio por cumplida la única favorable, ahora borrada: sin recuperarla se perdería el plazo. No vale la suya (`ownDate`). */
async function dateBefore(tx: TenantDb, vehicleId: string, ownDate: PlainDate | null): Promise<PlainDate | null> {
  const closed = await tx
    .selectFrom("core_reminder")
    .select("dueDate")
    .where("refModule", "=", "vehicles")
    .where("refType", "=", "vehicle")
    .where("refId", "=", vehicleId)
    .where("kind", "=", REMINDER.itv)
    .where("status", "=", "DONE")
    .$if(ownDate !== null, (query) => query.where("dueDate", "!=", ownDate))
    .orderBy("completedAt", "desc")
    .limit(1)
    .executeTakeFirst();
  return closed?.dueDate ?? null;
}

/**
 * Próxima inspección de la ficha tras escribir una (RF-VEH-21 a). Sale de la última favorable, y solo
 * cambia si cambia ésa: apuntar tarde una antigua o retocar otra no la mueve.
 *
 * - Pasar la inspección (`writtenId` es ahora la última favorable) cumple la fecha que hubiera, también
 *   una puesta a mano: manda la validez del informe, aunque venza ANTES. Al revés se perdería el plazo.
 *   Salvo que esa validez ya haya caducado y la puesta a mano sea posterior (se está metiendo el historial).
 *   Si no se sabe la validez, la fecha se vacía, salvo que quede tan lejos que no fuera la de ésta.
 * - Corregir o borrar lo recalcula, pero una fecha a mano POSTERIOR se queda: alguien la cambió después
 *   de registrar la inspección, y ésa es la que quiere.
 */
async function syncNextDate(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, profile: CountryProfile, before: readonly Facts[], writtenId: string | null): Promise<void> {
  const source = sourceOf(ctx, tx);
  const after = await factsOf(tx, vehicle.id);
  const [was, latest] = [latestFavorable(before), latestFavorable(after)];
  let next = vehicle.nextInspectionDate;
  if (was?.id !== latest?.id || was?.validUntilDate !== latest?.validUntilDate) {
    const validUntil = latest?.validUntilDate ?? null;
    const passed = latest !== null && latest.id === writtenId && was?.id !== latest.id;
    const byHand = next !== null && vehicle.nextInspectionSource !== "FROM_INSPECTION";
    const later = byHand && (validUntil === null || (next as PlainDate) > validUntil);
    // Al meter el historial, la validez de una antigua ya ha pasado: no es la próxima fecha.
    const expired = validUntil !== null && validUntil < todayOf(ctx);
    const keep = next !== null && (passed ? (validUntil === null ? daysBetween(latest.inspectionDate, next) > EARLY_DAYS : expired && later) : later);
    if (!keep) {
      next = latest === null ? await dateBefore(tx, vehicle.id, was?.validUntilDate ?? null) : validUntil;
      await tx.updateTable("vehicles_vehicle").set({ nextInspectionDate: next, nextInspectionSource: latest !== null ? "FROM_INSPECTION" : next === null ? null : "MANUAL", updatedAt: ctx.now }).where("id", "=", vehicle.id).execute();
    }
    if (next !== null) {
      await reviveInspection(source, vehicle, next);
    }
  }
  const recheck = pendingRecheck(after);
  if (recheck?.recheckByDate && recheck.id !== pendingRecheck(before)?.id) {
    await revive(source, { ref: refOf("inspection", recheck.id), kind: REMINDER.recheck, dedupeKey: recheckKey(recheck.id), titleKey: `vehicles.reminder.itvRecheck.${profile.key}`, titleParams: { vehicle: vehicle.name }, dueDate: recheck.recheckByDate });
  }
}

export async function createInspection(ctx: HouseholdContext, input: In["inspections"]["create"], t: Translate): Promise<Out["inspections"]["create"]> {
  requirePermission(ctx, "vehicles.record.create");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const vehicle = await writableVehicle(tx, input.vehicleId, "hasInspection");
    if (vehicle.isInspectionExempt) throw sectionDisabled();
    const odometerKm = input.odometerKm ?? null;
    if (odometerKm !== null && !vehicle.tracksOdometer) throw sectionDisabled();
    const settings = await readSettings(tx);
    const profile = countryProfile(settings.countryProfile);
    const before = await factsOf(tx, vehicle.id);
    const outcome = outcomeOf(ctx, vehicle, profile, input, doneDay(ctx, input.inspectionDate, "inspectionDate"), null, vehicle.nextInspectionDate, before);
    if (input.stationContactId) await assertContact(inTx, input.stationContactId);

    const id = createId();
    const ref = refOf("inspection", id);
    const source = sourceOf(ctx, tx);
    const amountCents = input.amountCents ?? null;
    await tx
      .insertInto("vehicles_inspection")
      .values({
        id,
        vehicleId: vehicle.id,
        ...outcome,
        stationContactId: input.stationContactId ?? null,
        reportNumber: input.reportNumber ?? null,
        odometerKm,
        defects: input.defects ?? null,
        amountCents,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .execute();
    await setAttachments(ctx, tx, ref, { document: input.documentAttachmentIds });
    const warnings = await setDerivedReading(source, vehicle.id, { sourceType: "inspection", sourceId: id, source: "INSPECTION", date: outcome.inspectionDate, km: odometerKm });
    const cost = await syncCost(
      ctx,
      tx,
      {
        entity: "inspection",
        id,
        vehicleId: vehicle.id,
        before: null,
        amountCents,
        date: outcome.inspectionDate,
        description: t(`vehicles.cost.inspection.${profile.key}`, { vehicle: vehicle.name }),
        options: input.cost,
        createExpenseByDefault: settings.createExpenseByDefault.inspection,
      },
      t,
    );
    await syncNextDate(ctx, tx, vehicle, profile, before, id);
    await emit(ctx, "vehicles.inspection.recorded", { vehicleId: vehicle.id, inspectionId: id, result: outcome.result }, { tx, ref, summaryParams: { vehicle: vehicle.name } });
    await refreshVehicle(source, vehicle.id);
    return detail(inTx, vehicle.id, id, t, cost, warnings);
  });
}

/** Cambia una inspección. También en un vehículo ya exento o sin la sección: es corregir su historial. */
export async function updateInspection(ctx: HouseholdContext, input: In["inspections"]["update"], t: Translate): Promise<Out["inspections"]["update"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await inspectionOf(tx, vehicle.id, input.inspectionId);
    if (input.odometerKm != null && input.odometerKm !== row.odometerKm && !vehicle.tracksOdometer) throw sectionDisabled();
    const settings = await readSettings(tx);
    const profile = countryProfile(settings.countryProfile);
    const inspectionDate = input.inspectionDate === undefined ? row.inspectionDate : doneDay(ctx, input.inspectionDate, "inspectionDate");
    const before = await factsOf(tx, vehicle.id);
    const wanted = {
      ...outcomeOf(ctx, vehicle, profile, input, inspectionDate, row, await validBefore(tx, row), before.filter((other) => other.id !== row.id && (other.inspectionDate < row.inspectionDate || other.createdAt < row.createdAt))),
      stationContactId: input.stationContactId === undefined ? row.stationContactId : input.stationContactId,
      reportNumber: input.reportNumber === undefined ? row.reportNumber : input.reportNumber,
      odometerKm: input.odometerKm === undefined ? row.odometerKm : input.odometerKm,
      defects: input.defects === undefined ? row.defects : input.defects,
      amountCents: input.amountCents === undefined ? row.amountCents : input.amountCents,
    };
    if (wanted.stationContactId !== null && wanted.stationContactId !== row.stationContactId) await assertContact(inTx, wanted.stationContactId);

    const ref = refOf("inspection", row.id);
    const source = sourceOf(ctx, tx);
    const changes = changedFields(row, wanted);
    const filesChanged = await setAttachments(ctx, tx, ref, { document: input.documentAttachmentIds });
    if (Object.keys(changes).length > 0 || filesChanged) await tx.updateTable("vehicles_inspection").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const warnings = await setDerivedReading(source, vehicle.id, { sourceType: "inspection", sourceId: row.id, source: "INSPECTION", date: inspectionDate, km: wanted.odometerKm });
    const description = t(`vehicles.cost.inspection.${profile.key}`, { vehicle: vehicle.name });
    const cost = await syncCost(
      ctx,
      tx,
      {
        entity: "inspection",
        id: row.id,
        vehicleId: vehicle.id,
        before: { amountCents: row.amountCents, date: row.inspectionDate, description },
        amountCents: wanted.amountCents,
        date: inspectionDate,
        description,
        options: input.cost,
        createExpenseByDefault: settings.createExpenseByDefault.inspection,
      },
      t,
    );
    await syncNextDate(ctx, tx, vehicle, profile, before, row.id);
    if (Object.keys(changes).length > 0 || filesChanged || cost) await emit(ctx, "vehicles.inspection.updated", { vehicleId: vehicle.id, inspectionId: row.id }, { tx, ref, summaryParams: { vehicle: vehicle.name } });
    await refreshVehicle(source, vehicle.id);
    return detail(inTx, vehicle.id, row.id, t, cost, warnings);
  });
}

export async function removeInspection(ctx: HouseholdContext, input: In["inspections"]["remove"] & RemoveOptions, _t: Translate): Promise<Out["inspections"]["remove"]> {
  requirePermission(ctx, "vehicles.record.delete");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await inspectionOf(tx, vehicle.id, input.inspectionId);
    requireDeleteRecord(ctx, row);
    const profile = countryProfile((await readSettings(tx)).countryProfile);
    const before = await factsOf(tx, vehicle.id);
    const ref = refOf("inspection", row.id);
    const source = sourceOf(ctx, tx);
    await dropCost(ctx, tx, "inspection", row.id, input.deleteExpense);
    await unlinkAll(ctx, tx, ref);
    await setDerivedReading(source, vehicle.id, { sourceType: "inspection", sourceId: row.id, source: "INSPECTION", date: row.inspectionDate, km: null });
    await tx.deleteFrom("vehicles_inspection").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, ref, { tx });
    await syncNextDate(ctx, tx, vehicle, profile, before, null);
    await emit(ctx, "vehicles.inspection.deleted", { vehicleId: vehicle.id, inspectionId: row.id }, { tx, ref, summaryParams: { vehicle: vehicle.name } });
    await cancelForFrom(source, ref);
    await refreshVehicle(source, vehicle.id);
  });
  return { id: input.inspectionId, deleted: true };
}
