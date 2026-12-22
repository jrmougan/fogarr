import { assumedKm } from "@fogarr/module-vehicles/domain/odometer-rules";
import type { ServiceRecord, VehicleWarning } from "@fogarr/module-vehicles/domain/types";
import type { Cost, PageQuery } from "@fogarr/core/contract";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { assertContact } from "@/core/contacts";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { setAttachments } from "./attachment-links";
import { canDeleteRecord, canUpdateRecord, contactRefs, readVehicle, refOf, requireDeleteRecord, sourceOf, writableVehicle, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost } from "./cost-link";
import { invalid, notFound, sectionDisabled } from "./errors";
import { moveResolution, requireIssue, resolveIssue } from "./issues.service";
import { odometerPoints, setDerivedReading } from "./odometer-store";
import { attachmentIdsOf, changedFields, doneDay, unlinkAll, type RemoveOptions } from "./record-support";
import { refreshVehicle } from "./refresh";
import { readSettings } from "./read-settings";

// Intervenciones (RF-VEH-16, RF-VEH-17 y RF-VEH-19). La «última vez» de los planes que cumplen la deduce
// `refreshVehicle` de lo que haya: aquí solo se guarda qué planes cumple cada una.

const recordQuery = (db: TenantDb) => db.selectFrom("vehicles_service_record").selectAll();
type RecordRow = Awaited<ReturnType<ReturnType<typeof recordQuery>["executeTakeFirstOrThrow"]>>;

/** De lo último a lo más antiguo; a igual día, lo último que se apuntó. */
const LATEST_FIRST = [
  { column: "serviceDate", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

async function toRecords(ctx: HouseholdContext, vehicle: VehicleRow, rows: readonly RecordRow[]): Promise<ServiceRecord[]> {
  if (rows.length === 0) return [];
  const refs = rows.map((row) => refOf("serviceRecord", row.id));
  const issueIds = [...new Set(rows.flatMap((row) => (row.issueId === null ? [] : [row.issueId])))];
  const [contact, invoices, photos, issues, plans] = await Promise.all([
    contactRefs(ctx, rows.map((row) => row.workshopContactId)),
    attachmentIdsOf(ctx, refs, "invoice"),
    attachmentIdsOf(ctx, refs, "photo"),
    issueIds.length === 0 ? [] : ctx.db.selectFrom("vehicles_issue").select(["id", "title"]).where("id", "in", issueIds).execute(),
    ctx.db
      .selectFrom("vehicles_service_record_plan")
      .innerJoin("vehicles_service_plan", "vehicles_service_plan.id", "vehicles_service_record_plan.servicePlanId")
      .select(["vehicles_service_record_plan.serviceRecordId", "vehicles_service_plan.id", "vehicles_service_plan.title"])
      .where("vehicles_service_record_plan.serviceRecordId", "in", rows.map((row) => row.id))
      .orderBy("vehicles_service_plan.title")
      .orderBy("vehicles_service_plan.id")
      .execute(),
  ]);
  const archived = vehicle.archivedAt !== null;
  return rows.map((row) => {
    const ref = refOf("serviceRecord", row.id);
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      kind: row.kind,
      serviceDate: row.serviceDate,
      odometerKm: row.odometerKm,
      title: row.title,
      issue: issues.find((issue) => issue.id === row.issueId) ?? null,
      workshopContactId: row.workshopContactId,
      workshopContact: contact(row.workshopContactId),
      isSelfService: row.isSelfService,
      description: row.description,
      amountCents: row.amountCents,
      warrantyUntilDate: row.warrantyUntilDate,
      warrantyUntilKm: row.warrantyUntilKm,
      needsReview: row.needsReview,
      plans: plans.filter((plan) => plan.serviceRecordId === row.id).map(({ id, title }) => ({ id, title })),
      invoiceAttachmentIds: invoices(ref),
      photoAttachmentIds: photos(ref),
      createdByMemberId: row.createdByMemberId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canUpdate: !archived && canUpdateRecord(ctx),
      canDelete: !archived && canDeleteRecord(ctx, row),
    };
  });
}

async function recordOf(db: TenantDb, vehicleId: string, id: string): Promise<RecordRow> {
  const row = await recordQuery(db).where("id", "=", id).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Intervención");
  return row;
}

async function detail(ctx: HouseholdContext, vehicleId: string, id: string, t: Translate, written: Cost | null = null, warnings: VehicleWarning[] = []): Promise<Out["serviceRecords"]["get"]> {
  const vehicle = await readVehicle(ctx, vehicleId);
  const [record] = await toRecords(ctx, vehicle, [await recordOf(ctx.db, vehicle.id, id)]);
  return { ...(record as ServiceRecord), cost: await costForDetail(ctx, "serviceRecord", id, t, written), warnings };
}

export async function listServiceRecords(ctx: HouseholdContext, input: In["serviceRecords"]["list"] & PageQuery, _t: Translate): Promise<Out["serviceRecords"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const { servicePlanId } = input;
  let query = recordQuery(ctx.db).where("vehicleId", "=", vehicle.id);
  if (servicePlanId !== undefined) {
    await requirePlans(ctx.db, vehicle.id, [servicePlanId]);
    query = query.where("id", "in", (eb) => eb.selectFrom("vehicles_service_record_plan").select("serviceRecordId").where("servicePlanId", "=", servicePlanId));
  }
  const page = toPage(await keysetPage(query, { table: "vehicles_service_record", orderBy: LATEST_FIRST, query: input }).execute(), input, (row) => row);
  return { items: await toRecords(ctx, vehicle, page.items), nextCursor: page.nextCursor };
}

export async function getServiceRecord(ctx: HouseholdContext, input: In["serviceRecords"]["get"], t: Translate): Promise<Out["serviceRecords"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  return detail(ctx, input.vehicleId, input.serviceRecordId, t);
}

/** Los planes, que tienen que ser de ESTE vehículo. */
async function requirePlans(db: TenantDb, vehicleId: string, ids: readonly string[]) {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return [];
  const plans = await db.selectFrom("vehicles_service_plan").select(["id", "intervalKm"]).where("vehicleId", "=", vehicleId).where("id", "in", wanted).orderBy("id").execute();
  if (plans.length !== wanted.length) throw notFound("Plan");
  return plans;
}

/**
 * Kilómetros con los que queda. Si cumple un plan por kilómetros y no los trae, los que marcaba el
 * vehículo ese día: sin ellos el plan dejaría de vencer. Supuestos, no crean lectura. `ownReadingId`: la
 * suya, que no cuenta, porque si se quita es que estaba mal.
 */
async function kmOf(tx: TenantDb, vehicle: VehicleRow, date: PlainDate, km: number | null, plans: ReadonlyArray<{ intervalKm: number | null }>, ownReadingId?: string): Promise<number | null> {
  if (km !== null || !vehicle.tracksOdometer || !plans.some((plan) => plan.intervalKm !== null)) return km;
  const assumed = assumedKm((await odometerPoints(tx, vehicle.id)).filter((point) => point.id !== ownReadingId), date);
  if (assumed === null) throw invalid("odometerKm", "Indica los kilómetros: el plan que cumple va por kilómetros");
  return assumed;
}

function checkFields(record: { serviceDate: PlainDate; workshopContactId: string | null; isSelfService: boolean; warrantyUntilDate: PlainDate | null }): void {
  if (record.isSelfService && record.workshopContactId !== null) throw invalid("workshopContactId", "O lo hizo un taller o lo hiciste tú");
  if (record.warrantyUntilDate !== null && record.warrantyUntilDate < record.serviceDate) throw invalid("warrantyUntilDate", "La garantía termina antes de la intervención");
}

async function setPlans(ctx: HouseholdContext, tx: TenantDb, serviceRecordId: string, wanted: readonly string[], current: readonly string[]): Promise<boolean> {
  const removed = current.filter((id) => !wanted.includes(id));
  const added = wanted.filter((id) => !current.includes(id));
  if (removed.length > 0) await tx.deleteFrom("vehicles_service_record_plan").where("serviceRecordId", "=", serviceRecordId).where("servicePlanId", "in", removed).execute();
  if (added.length > 0) await tx.insertInto("vehicles_service_record_plan").values(added.map((servicePlanId) => ({ id: createId(), serviceRecordId, servicePlanId, createdAt: ctx.now, updatedAt: ctx.now }))).execute();
  return removed.length > 0 || added.length > 0;
}

export async function createServiceRecord(ctx: HouseholdContext, input: In["serviceRecords"]["create"], t: Translate): Promise<Out["serviceRecords"]["create"]> {
  requirePermission(ctx, "vehicles.record.create");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const sentKm = input.odometerKm ?? null;
    if (sentKm !== null && !vehicle.tracksOdometer) throw sectionDisabled();
    const serviceDate = doneDay(ctx, input.serviceDate, "serviceDate");
    const plans = await requirePlans(tx, vehicle.id, input.servicePlanIds ?? []);
    const issue = input.issueId ? await requireIssue(tx, vehicle.id, input.issueId) : null;
    const record = {
      kind: input.kind ?? (issue ? "REPAIR" : "MAINTENANCE"),
      serviceDate,
      odometerKm: await kmOf(tx, vehicle, serviceDate, sentKm, plans),
      title: input.title,
      issueId: issue?.id ?? null,
      workshopContactId: input.workshopContactId ?? null,
      isSelfService: input.isSelfService ?? false,
      description: input.description ?? null,
      amountCents: input.amountCents ?? null,
      warrantyUntilDate: input.warrantyUntilDate ?? null,
      warrantyUntilKm: input.warrantyUntilKm ?? null,
    };
    checkFields(record);
    if (record.workshopContactId !== null) await assertContact(inTx, record.workshopContactId);

    const id = createId();
    const ref = refOf("serviceRecord", id);
    const source = sourceOf(ctx, tx);
    await tx.insertInto("vehicles_service_record").values({ id, vehicleId: vehicle.id, ...record, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now }).execute();
    await setPlans(ctx, tx, id, plans.map((plan) => plan.id), []);
    await setAttachments(ctx, tx, ref, { invoice: input.invoiceAttachmentIds, photo: input.photoAttachmentIds });
    const warnings = await setDerivedReading(source, vehicle.id, { sourceType: "serviceRecord", sourceId: id, source: "SERVICE", date: serviceDate, km: sentKm });
    const cost = await syncCost(
      ctx,
      tx,
      {
        entity: "serviceRecord",
        id,
        vehicleId: vehicle.id,
        before: null,
        amountCents: record.amountCents,
        date: serviceDate,
        description: t("vehicles.cost.serviceRecord", { title: record.title, vehicle: vehicle.name }),
        options: input.cost,
        createExpenseByDefault: (await readSettings(tx)).createExpenseByDefault.serviceRecord,
      },
      t,
    );
    await emit(
      ctx,
      "vehicles.serviceRecord.recorded",
      { vehicleId: vehicle.id, serviceRecordId: id, kind: record.kind, servicePlanIds: plans.map((plan) => plan.id) },
      { tx, ref, summaryParams: { title: record.title, vehicle: vehicle.name } },
    );
    if (issue) await resolveIssue(ctx, tx, vehicle, issue, serviceDate);
    await refreshVehicle(source, vehicle.id);
    return detail(inTx, vehicle.id, id, t, cost, warnings);
  });
}

/**
 * Cambia una intervención. Editarla, aunque no cambie nada, la da por revisada («pendiente de
 * completar»). Enlazarla a otra avería la resuelve; si ya era la suya, una que se reabrió sigue abierta.
 */
export async function updateServiceRecord(ctx: HouseholdContext, input: In["serviceRecords"]["update"], t: Translate): Promise<Out["serviceRecords"]["update"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await recordOf(tx, vehicle.id, input.serviceRecordId);
    const ref = refOf("serviceRecord", row.id);
    const source = sourceOf(ctx, tx);
    if (input.odometerKm != null && input.odometerKm !== row.odometerKm && !vehicle.tracksOdometer) throw sectionDisabled();

    const linked = (await tx.selectFrom("vehicles_service_record_plan").select("servicePlanId").where("serviceRecordId", "=", row.id).execute()).map((item) => item.servicePlanId);
    const plans = await requirePlans(tx, vehicle.id, input.servicePlanIds ?? linked);
    const issueId = input.issueId === undefined ? row.issueId : input.issueId;
    const issue = issueId === null ? null : await requireIssue(tx, vehicle.id, issueId);
    const serviceDate = input.serviceDate === undefined ? row.serviceDate : doneDay(ctx, input.serviceDate, "serviceDate");
    // Solo son de verdad los kilómetros que alguien ha dicho: los supuestos no tienen lectura.
    const reading = await tx.selectFrom("vehicles_odometer_reading").select("id").where("sourceType", "=", "serviceRecord").where("sourceId", "=", row.id).executeTakeFirst();
    const statedKm = input.odometerKm === undefined ? (reading || !vehicle.tracksOdometer ? row.odometerKm : null) : input.odometerKm;
    const wanted = {
      kind: input.kind ?? row.kind,
      serviceDate,
      odometerKm: await kmOf(tx, vehicle, serviceDate, statedKm, plans, reading?.id),
      title: input.title ?? row.title,
      issueId,
      workshopContactId: input.workshopContactId === undefined ? row.workshopContactId : input.workshopContactId,
      isSelfService: input.isSelfService ?? row.isSelfService,
      description: input.description === undefined ? row.description : input.description,
      amountCents: input.amountCents === undefined ? row.amountCents : input.amountCents,
      warrantyUntilDate: input.warrantyUntilDate === undefined ? row.warrantyUntilDate : input.warrantyUntilDate,
      warrantyUntilKm: input.warrantyUntilKm === undefined ? row.warrantyUntilKm : input.warrantyUntilKm,
      needsReview: false,
    };
    checkFields(wanted);
    if (wanted.workshopContactId !== null && wanted.workshopContactId !== row.workshopContactId) await assertContact(inTx, wanted.workshopContactId);

    const changes = changedFields(row, wanted);
    const plansChanged = await setPlans(ctx, tx, row.id, plans.map((plan) => plan.id), linked);
    const filesChanged = await setAttachments(ctx, tx, ref, { invoice: input.invoiceAttachmentIds, photo: input.photoAttachmentIds });
    if (Object.keys(changes).length > 0 || plansChanged || filesChanged) await tx.updateTable("vehicles_service_record").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const warnings =
      vehicle.tracksOdometer || reading ? await setDerivedReading(source, vehicle.id, { sourceType: "serviceRecord", sourceId: row.id, source: "SERVICE", date: serviceDate, km: statedKm }) : [];
    const describe = (title: string) => t("vehicles.cost.serviceRecord", { title, vehicle: vehicle.name });
    const cost = await syncCost(
      ctx,
      tx,
      {
        entity: "serviceRecord",
        id: row.id,
        vehicleId: vehicle.id,
        before: { amountCents: row.amountCents, date: row.serviceDate, description: describe(row.title) },
        amountCents: wanted.amountCents,
        date: serviceDate,
        description: describe(wanted.title),
        options: input.cost,
        createExpenseByDefault: (await readSettings(tx)).createExpenseByDefault.serviceRecord,
      },
      t,
    );
    if (Object.keys(changes).length > 0 || plansChanged || filesChanged || cost) {
      await emit(ctx, "vehicles.serviceRecord.updated", { vehicleId: vehicle.id, serviceRecordId: row.id }, { tx, ref, summaryParams: { title: wanted.title, vehicle: vehicle.name } });
    }
    if (issue && issue.id !== row.issueId) await resolveIssue(ctx, tx, vehicle, issue, serviceDate);
    else if (issue && serviceDate !== row.serviceDate) await moveResolution(ctx, tx, issue, row.serviceDate, serviceDate);
    await refreshVehicle(source, vehicle.id);
    return detail(inTx, vehicle.id, row.id, t, cost, warnings);
  });
}

/** Borra una intervención, su lectura y su coste. La avería que arregló no se reabre; los planes que cumplió vuelven a la vez anterior (RF-VEH-17 b). */
export async function removeServiceRecord(ctx: HouseholdContext, input: In["serviceRecords"]["remove"] & RemoveOptions, _t: Translate): Promise<Out["serviceRecords"]["remove"]> {
  requirePermission(ctx, "vehicles.record.delete");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await recordOf(tx, vehicle.id, input.serviceRecordId);
    requireDeleteRecord(ctx, row);
    const ref = refOf("serviceRecord", row.id);
    const source = sourceOf(ctx, tx);
    await dropCost(ctx, tx, "serviceRecord", row.id, input.deleteExpense);
    await unlinkAll(ctx, tx, ref);
    await setDerivedReading(source, vehicle.id, { sourceType: "serviceRecord", sourceId: row.id, source: "SERVICE", date: row.serviceDate, km: null });
    await tx.deleteFrom("vehicles_service_record").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, ref, { tx });
    await emit(ctx, "vehicles.serviceRecord.deleted", { vehicleId: vehicle.id, serviceRecordId: row.id }, { tx, ref, summaryParams: { title: row.title, vehicle: vehicle.name } });
    await refreshVehicle(source, vehicle.id);
  });
  return { id: input.serviceRecordId, deleted: true };
}
