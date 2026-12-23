import type { UpdateVisitInput, VetVisit } from "@fogarr/module-pets/domain/types";
import { toPlainTime, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { Cost, PageQuery } from "@fogarr/core/contract";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { documentCounts, releaseAttachments, removeDocumentsOf, setAttachments } from "./attachment-links";
import { refreshCarePlans } from "./care-plan-refresh";
import { canDeleteRecord, changedFields, contactRefs, doneDay, isCurrent, lockCurrentPet, lockPet, refOf, requireDeleteRecord, sourceOf, todayOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost, type CostChange, type CostOf } from "./cost-link";
import { closeReminder } from "./declare-reminder";
import { invalid, notFound, visitAlreadyCompleted } from "./errors";
import { declareFollowUp, declareVisit, visitQuery, type VisitRow } from "./health-reminders";
import { assertLinks, attachmentIdsOf, planChange, planNames, sent } from "./health-support";
import { followUpKey, visitKey } from "./reminder-keys";
import { PATHS } from "./resolvers";
import { setVisitWeight } from "./weights.service";

type VetVisitDetail = Out["visits"]["get"];

// Visitas al veterinario, programadas y hechas (RF-MAS-50 a RF-MAS-52). El importe NO se guarda aquí: vive en
// `core_cost` (`cost-link.ts`).

// ---------------------------------------------------------------------------------------
// Lecturas

const LATEST_FIRST = [
  { column: "visitDate", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

async function toVisits(ctx: HouseholdContext, rows: readonly VisitRow[]): Promise<VetVisit[]> {
  if (rows.length === 0) return [];
  const refs = rows.map((row) => refOf("vetVisit", row.id));
  const [pets, contact, plan, weights, documents, invoices, papers] = await Promise.all([
    ctx.db.selectFrom("pets_pet").select(["id", "name"]).where("id", "in", [...new Set(rows.map((row) => row.petId))]).execute(),
    contactRefs(ctx, rows.map((row) => row.contactId)),
    planNames(ctx.db, rows.map((row) => row.carePlanId)),
    ctx.db.selectFrom("pets_weight_entry").select(["visitId", "weightGrams"]).where("visitId", "in", rows.map((row) => row.id)).execute(),
    attachmentIdsOf(ctx, refs, "document"),
    // Una factura dice lo que costó: sin permiso para ver costes, no se enseña.
    attachmentIdsOf(ctx, ctx.can("pets.cost.read") ? refs : [], "invoice"),
    documentCounts(ctx, "vetVisit", rows),
  ]);
  return rows.map((row) => ({
    id: row.id,
    petId: row.petId,
    petName: pets.find((pet) => pet.id === row.petId)?.name ?? "",
    status: row.status,
    visitDate: row.visitDate,
    startsAt: row.startsAt?.toISOString() ?? null,
    startTime: row.startsAt === null ? null : toPlainTime(row.startsAt, ctx.household.timezone),
    reason: row.reason,
    reasonText: row.reasonText,
    contactId: row.contactId,
    contact: contact(row.contactId),
    vetName: row.vetName,
    diagnosis: row.diagnosis,
    notes: row.notes,
    followUpDate: row.followUpDate,
    carePlanId: row.carePlanId,
    carePlanName: plan(row.carePlanId),
    weightGrams: weights.find((weight) => weight.visitId === row.id)?.weightGrams ?? null,
    documentAttachmentIds: documents(refOf("vetVisit", row.id)),
    invoiceAttachmentIds: invoices(refOf("vetVisit", row.id)),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: ctx.can("pets.health.update"),
    canDelete: canDeleteRecord(ctx, row.createdByMemberId),
    documentCount: papers(row.id),
  }));
}

async function visitOf(db: TenantDb, id: string): Promise<VisitRow> {
  const row = await visitQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Visita");
  return row;
}

/** Lo que se registró en ella (RF-MAS-51 b). */
async function recordsOf(ctx: HouseholdContext, visitId: string, t: Translate): Promise<VetVisitDetail["records"]> {
  const [vaccinations, dewormings, medications] = await Promise.all([
    ctx.db.selectFrom("pets_vaccination").select(["id", "petId", "name", "administeredOn"]).where("visitId", "=", visitId).orderBy("createdAt").orderBy("id").execute(),
    ctx.db.selectFrom("pets_deworming").select(["id", "petId", "type", "administeredOn"]).where("visitId", "=", visitId).orderBy("createdAt").orderBy("id").execute(),
    ctx.db.selectFrom("pets_medication").select(["id", "petId", "name", "startDate"]).where("visitId", "=", visitId).orderBy("createdAt").orderBy("id").execute(),
  ]);
  return [
    ...vaccinations.map((row) => ({ kind: "VACCINATION", id: row.id, title: row.name, date: row.administeredOn, path: PATHS.vaccination(row.petId, row.id) })),
    ...dewormings.map((row) => ({ kind: "DEWORMING", id: row.id, title: t(`pets.dewormingTitle.${row.type}`), date: row.administeredOn, path: PATHS.deworming(row.petId, row.id) })),
    ...medications.map((row) => ({ kind: "MEDICATION", id: row.id, title: row.name, date: row.startDate, path: PATHS.medication(row.petId, row.id) })),
  ];
}

async function detail(ctx: HouseholdContext, visitId: string, t: Translate, written: Cost | null = null): Promise<VetVisitDetail> {
  const row = await visitOf(ctx.db, visitId);
  const [[visit], cost, records] = await Promise.all([toVisits(ctx, [row]), costForDetail(ctx, "vetVisit", row.id, t, written), recordsOf(ctx, row.id, t)]);
  return { ...(visit as VetVisit), cost, records };
}

export async function listVisits(ctx: HouseholdContext, input: In["visits"]["list"] & PageQuery, _t: Translate): Promise<Out["visits"]["list"]> {
  requirePermission(ctx, "pets.health.read");
  let query = visitQuery(ctx.db);
  if (input.petId !== undefined) query = query.where("petId", "=", input.petId);
  if (input.status !== undefined) query = query.where("status", "=", input.status);
  const page = toPage(await keysetPage(query, { table: "pets_vet_visit", orderBy: LATEST_FIRST, query: input }).execute(), input, (row) => row);
  return { items: await toVisits(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getVisit(ctx: HouseholdContext, input: In["visits"]["get"], t: Translate): Promise<Out["visits"]["get"]> {
  requirePermission(ctx, "pets.health.read");
  return detail(ctx, input.visitId, t);
}

// ---------------------------------------------------------------------------------------
// Escrituras

const announce = (ctx: HouseholdContext, tx: TenantDb, event: "scheduled" | "completed" | "updated" | "cancelled" | "deleted", pet: PetRow, visit: Pick<VisitRow, "id" | "visitDate">) =>
  emit(ctx, `pets.vetVisit.${event}`, { petId: pet.id, visitId: visit.id, visitDate: visit.visitDate }, { tx, ref: refOf("vetVisit", visit.id), summaryParams: { pet: pet.name } });

/** El coste lo ve y lo escribe quien tiene `pets.cost.read`, también para quitarlo. */
const requireCostAccess = (ctx: HouseholdContext, input: UpdateVisitInput) => {
  if (input.cost !== undefined) requirePermission(ctx, "pets.cost.read");
};

/** Lo que solo tiene una visita ya hecha. */
function assertOnlyDone(status: VisitRow["status"], input: UpdateVisitInput): void {
  if (status === "COMPLETED") return;
  for (const field of ["weightGrams", "diagnosis", "cost", "followUpDate"] as const) {
    if (input[field] != null) throw invalid(field, "Solo se puede indicar en una visita ya hecha");
  }
}

const assertFollowUp = (followUpDate: PlainDate | null, visitDate: PlainDate) => {
  if (followUpDate !== null && followUpDate < visitDate) throw invalid("followUpDate", "La revisión no puede ser antes que la visita");
};

const startOf = (ctx: HouseholdContext, date: PlainDate, time: string | null | undefined) => (time ? zonedInstant(date, time, ctx.household.timezone) : null);

/** El aviso de «volver el…». Con una fecha ya pasada (se está cargando el historial) no se avisa. */
async function syncFollowUp(ctx: HouseholdContext, tx: TenantDb, pet: PetRow, visitId: string, followUpDate: PlainDate | null): Promise<void> {
  const source = sourceOf(ctx, tx);
  if (followUpDate !== null && isCurrent(pet) && followUpDate >= todayOf(ctx)) await declareFollowUp(source, pet, visitId, followUpDate, true);
  else await closeReminder(source, followUpKey(visitId), null);
}

/** Programa una visita o registra una ya hecha. */
export async function createVisit(ctx: HouseholdContext, input: In["visits"]["create"], t: Translate): Promise<Out["visits"]["create"]> {
  requirePermission(ctx, "pets.health.create");
  requireCostAccess(ctx, input);
  assertOnlyDone(input.status, input);
  const done = input.status === "COMPLETED";
  const visitDate = done ? doneDay(ctx, input.visitDate, "visitDate") : input.visitDate;
  assertFollowUp(input.followUpDate ?? null, visitDate);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pet = await lockCurrentPet(tx, input.petId);
    const links = { carePlanId: input.carePlanId ?? null, contactId: input.contactId ?? null };
    await assertLinks(inside, pet.id, "VISIT", links, null);
    const visit = await tx
      .insertInto("pets_vet_visit")
      .values({
        id: createId(),
        petId: pet.id,
        status: input.status,
        visitDate,
        startsAt: startOf(ctx, visitDate, input.startTime),
        reason: input.reason ?? "CHECKUP",
        reasonText: input.reasonText ?? null,
        ...links,
        vetName: input.vetName ?? null,
        diagnosis: input.diagnosis ?? null,
        notes: input.notes ?? null,
        followUpDate: input.followUpDate ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    // Antes que el coste: su gasto nace ya con la factura.
    await setAttachments(ctx, tx, refOf("vetVisit", visit.id), { document: input.documentAttachmentIds, invoice: input.invoiceAttachmentIds });
    if (!done) {
      await declareVisit(sourceOf(ctx, tx), pet, visit);
      await announce(ctx, tx, "scheduled", pet, visit);
      return detail(inside, visit.id, t);
    }
    await setVisitWeight(ctx, tx, pet, visit, input.weightGrams);
    const { cost } = await syncCost(ctx, tx, { of: visitCost(pet, visit.id, t), dateBefore: null, date: visitDate, input: input.cost }, t);
    await refreshCarePlans(sourceOf(ctx, tx), pet, planChange(null, visit.carePlanId, visitDate));
    if (visit.followUpDate !== null) await syncFollowUp(ctx, tx, pet, visit.id, visit.followUpDate);
    await announce(ctx, tx, "completed", pet, visit);
    return detail(inside, visit.id, t, cost);
  });
}

const visitCost = (pet: Pick<PetRow, "id" | "name">, id: string, t: Translate): CostOf => ({ type: "vetVisit", id, subject: refOf("pet", pet.id), description: t("pets.cost.vetVisit", { pet: pet.name }) });

/** Guarda lo enviado. `completing`: además pasa de programada a hecha, siendo la misma visita. */
async function save(ctx: HouseholdContext, tx: TenantDb, pet: PetRow, row: VisitRow, input: UpdateVisitInput, completing: boolean, t: Translate): Promise<Cost | null> {
  const status = completing ? "COMPLETED" : row.status;
  assertOnlyDone(status, input);
  let visitDate = input.visitDate ?? row.visitDate;
  let startTime = input.startTime === undefined ? (row.startsAt === null ? null : toPlainTime(row.startsAt, ctx.household.timezone)) : input.startTime;
  if (completing && input.visitDate === undefined && row.visitDate > todayOf(ctx)) {
    // La adelantaron: fue hoy, y la hora de la cita ya no vale.
    visitDate = todayOf(ctx);
    if (input.startTime === undefined) startTime = null;
  } else if (status === "COMPLETED" && (completing || visitDate !== row.visitDate)) visitDate = doneDay(ctx, visitDate, "visitDate");

  const startsAt = startOf(ctx, visitDate, startTime);
  const timeChanged = startsAt?.getTime() !== row.startsAt?.getTime();
  const wanted = {
    status,
    visitDate,
    reason: sent(input.reason, row.reason),
    reasonText: sent(input.reasonText, row.reasonText),
    contactId: sent(input.contactId, row.contactId),
    vetName: sent(input.vetName, row.vetName),
    diagnosis: sent(input.diagnosis, row.diagnosis),
    notes: sent(input.notes, row.notes),
    followUpDate: sent(input.followUpDate, row.followUpDate),
    carePlanId: sent(input.carePlanId, row.carePlanId),
  };
  assertFollowUp(wanted.followUpDate, visitDate);
  await assertLinks({ ...ctx, db: tx }, pet.id, "VISIT", wanted, { ...row, kind: "VISIT" });

  const changes = changedFields(row, wanted);
  const files = await setAttachments(ctx, tx, refOf("vetVisit", row.id), { document: input.documentAttachmentIds, invoice: input.invoiceAttachmentIds });
  const fields = Object.keys(changes).length > 0 || timeChanged;
  if (fields || files) await tx.updateTable("pets_vet_visit").set({ ...changes, startsAt, updatedAt: ctx.now }).where("id", "=", row.id).execute();

  const source = sourceOf(ctx, tx);
  let cost: CostChange = { changed: false, cost: null };
  let weighed = false;
  if (status === "COMPLETED") {
    weighed = await setVisitWeight(ctx, tx, pet, { id: row.id, visitDate }, input.weightGrams);
    cost = await syncCost(ctx, tx, { of: visitCost(pet, row.id, t), dateBefore: row.visitDate, date: visitDate, input: input.cost }, t);
    // Una visita cumple su pauta solo cuando está hecha.
    if (fields) await refreshCarePlans(source, pet, planChange(completing ? null : row.carePlanId, wanted.carePlanId, visitDate));
    if (completing) await closeReminder(source, visitKey(row.id), visitDate);
    if (completing ? wanted.followUpDate !== null : wanted.followUpDate !== row.followUpDate) await syncFollowUp(ctx, tx, pet, row.id, wanted.followUpDate);
  } else if (status === "SCHEDULED" && isCurrent(pet)) {
    const moved = visitDate !== row.visitDate || timeChanged;
    if (moved) await declareVisit(source, pet, { id: row.id, visitDate, startsAt }, true);
  }
  if (fields || files || weighed || cost.changed) await announce(ctx, tx, completing ? "completed" : "updated", pet, { id: row.id, visitDate });
  return cost.cost;
}

/** Cambia una visita, también una ya hecha: es su historial. */
export async function updateVisit(ctx: HouseholdContext, input: In["visits"]["update"], t: Translate): Promise<Out["visits"]["update"]> {
  requirePermission(ctx, "pets.health.update");
  requireCostAccess(ctx, input);
  return ctx.db.transaction(async (tx) => {
    const pet = await lockPet(tx, (await visitOf(tx, input.visitId)).petId);
    const cost = await save(ctx, tx, pet, await visitOf(tx, input.visitId), input, false, t);
    return detail({ ...ctx, db: tx }, input.visitId, t, cost);
  });
}

/** Una programada pasa a hecha, con lo que se indique. De dos a la vez, la segunda recibe 409. */
export async function completeVisit(ctx: HouseholdContext, input: In["visits"]["complete"], t: Translate): Promise<Out["visits"]["complete"]> {
  requirePermission(ctx, "pets.health.update");
  requireCostAccess(ctx, input);
  return ctx.db.transaction(async (tx) => {
    const pet = await lockPet(tx, (await visitOf(tx, input.visitId)).petId);
    const row = await visitOf(tx, input.visitId);
    if (row.status !== "SCHEDULED") throw visitAlreadyCompleted();
    const cost = await save(ctx, tx, pet, row, input, true, t);
    return detail({ ...ctx, db: tx }, row.id, t, cost);
  });
}

export async function cancelVisit(ctx: HouseholdContext, input: In["visits"]["cancel"], t: Translate): Promise<Out["visits"]["cancel"]> {
  requirePermission(ctx, "pets.health.update");
  return ctx.db.transaction(async (tx) => {
    const pet = await lockPet(tx, (await visitOf(tx, input.visitId)).petId);
    const row = await visitOf(tx, input.visitId);
    if (row.status !== "SCHEDULED") throw visitAlreadyCompleted();
    await tx.updateTable("pets_vet_visit").set({ status: "CANCELLED", updatedAt: ctx.now }).where("id", "=", row.id).execute();
    await closeReminder(sourceOf(ctx, tx), visitKey(row.id), null);
    await announce(ctx, tx, "cancelled", pet, row);
    return detail({ ...ctx, db: tx }, row.id, t);
  });
}

/** Borra una visita con su peso, su coste y sus avisos (RF-MAS-115). Lo registrado en ella se conserva, sin visita. */
export async function removeVisit(ctx: HouseholdContext, input: In["visits"]["remove"], _t: Translate): Promise<Out["visits"]["remove"]> {
  requirePermission(ctx, "pets.health.delete");
  await ctx.db.transaction(async (tx) => {
    const pet = await lockPet(tx, (await visitOf(tx, input.visitId)).petId);
    const row = await visitOf(tx, input.visitId);
    requireDeleteRecord(ctx, row.createdByMemberId);
    const ref = refOf("vetVisit", row.id);
    await setVisitWeight(ctx, tx, pet, row, null);
    await dropCost(ctx, tx, "vetVisit", row.id, input.deleteExpense === undefined ? undefined : String(input.deleteExpense) === "true");
    await releaseAttachments(ctx, tx, [ref]);
    await removeDocumentsOf(ctx, tx, [ref]);
    await tx.deleteFrom("pets_vet_visit").where("id", "=", row.id).execute();
    const source = sourceOf(ctx, tx);
    if (row.status === "COMPLETED") await refreshCarePlans(source, pet, planChange(row.carePlanId, null, row.visitDate));
    await cancelForFrom(source, ref);
    await announce(ctx, tx, "deleted", pet, row);
  });
  return { id: input.visitId, deleted: true };
}
