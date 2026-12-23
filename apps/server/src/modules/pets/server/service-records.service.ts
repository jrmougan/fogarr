import { isReservable, type PetServiceKind } from "@fogarr/module-pets/domain/enums";
import type { CostInput, ServiceRecord, UpdateServiceRecordInput } from "@fogarr/module-pets/domain/types";
import type { Cost, PageQuery } from "@fogarr/core/contract";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { assertContact } from "@/core/contacts";
import { lockCostSource } from "@/core/costs";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { countDocumentsOf } from "@/core/documents";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { releaseAttachments, removeDocumentsOf, setAttachments } from "./attachment-links";
import { createOnce, isSamePayment } from "./client-id";
import { changedFields, contactRefs, doneDay, lockCurrentPet, lockPet, petQuery, refOf, todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost, type CostOf } from "./cost-link";
import { alreadySaved, invalid, notFound, serviceCancelled, serviceNotCancellable } from "./errors";
import { attachmentIdsOf } from "./health-support";
import { lockPolicy } from "./insurance-reminders";

// Servicios y otros gastos (RF-MAS-112) y el pago de una prima (RF-MAS-72). El importe vive en `core_cost`:
// se apunta a la mascota o, si la póliza cubre a varias, a la póliza. Lo que se reserva admite una fecha futura;
// la fecha de su coste es siempre la del pago.

const serviceQuery = (db: TenantDb) => db.selectFrom("pets_service_record").selectAll();
type ServiceRow = Awaited<ReturnType<ReturnType<typeof serviceQuery>["executeTakeFirstOrThrow"]>>;

const LATEST_FIRST = [
  { column: "startDate", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

async function toServices(ctx: HouseholdContext, rows: readonly ServiceRow[]): Promise<ServiceRecord[]> {
  if (rows.length === 0) return [];
  const petIds = [...new Set(rows.flatMap((row) => row.petId ?? []))];
  const canManage = ctx.can("pets.supply.manage");
  const today = todayOf(ctx);
  const [contact, receipts, pets, papers] = await Promise.all([
    contactRefs(ctx, rows.map((row) => row.contactId)),
    // Un ticket dice lo que costó.
    attachmentIdsOf(ctx, ctx.can("pets.cost.read") ? rows.map((row) => refOf("serviceRecord", row.id)) : [], "receipt"),
    petIds.length === 0 ? [] : ctx.db.selectFrom("pets_pet").select(["id", "name"]).where("id", "in", petIds).execute(),
    countDocumentsOf(ctx.db, refOf("serviceRecord", ""), canManage ? rows.map((row) => row.id) : []),
  ]);
  return rows.map((row) => ({
    id: row.id,
    petId: row.petId,
    petName: pets.find((pet) => pet.id === row.petId)?.name ?? null,
    policyId: ctx.can("pets.insurance.read") ? row.policyId : null,
    kind: row.kind,
    title: row.title,
    startDate: row.startDate,
    endDate: row.endDate,
    cancelledOn: row.cancelledOn,
    canCancel: canManage && isCancellable(row, today),
    contactId: row.contactId,
    contact: contact(row.contactId),
    notes: row.notes,
    receiptAttachmentIds: receipts(refOf("serviceRecord", row.id)),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: canManage,
    canDelete: canManage,
    documentCount: papers.get(row.id) ?? 0,
  }));
}

/** Una reserva se cancela hasta el día en que empieza, incluido. */
const isCancellable = (row: Pick<ServiceRow, "kind" | "startDate" | "cancelledOn">, today: PlainDate) => row.cancelledOn === null && isReservable(row.kind) && row.startDate >= today;

async function serviceOf(db: TenantDb, id: string): Promise<ServiceRow> {
  const row = await serviceQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Servicio");
  return row;
}

async function detail(ctx: HouseholdContext, id: string, t: Translate, written: Cost | null = null): Promise<Out["serviceRecords"]["get"]> {
  const [service] = await toServices(ctx, [await serviceOf(ctx.db, id)]);
  return { ...(service as ServiceRecord), cost: await costForDetail(ctx, "serviceRecord", id, t, written) };
}

export async function listServices(ctx: HouseholdContext, input: In["serviceRecords"]["list"] & PageQuery, _t: Translate): Promise<Out["serviceRecords"]["list"]> {
  requirePermission(ctx, "pets.cost.read");
  let query = serviceQuery(ctx.db);
  if (input.petId !== undefined) query = query.where("petId", "=", input.petId);
  if (input.policyId !== undefined) {
    requirePermission(ctx, "pets.insurance.read");
    query = query.where("policyId", "=", input.policyId);
  }
  const page = toPage(await keysetPage(query, { table: "pets_service_record", orderBy: LATEST_FIRST, query: input }).execute(), input, (row) => row);
  return { items: await toServices(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getService(ctx: HouseholdContext, input: In["serviceRecords"]["get"], t: Translate): Promise<Out["serviceRecords"]["get"]> {
  requirePermission(ctx, "pets.cost.read");
  return detail(ctx, input.serviceRecordId, t);
}

// ---------------------------------------------------------------------------------------
// Escrituras

/** El coste lo ve y lo escribe quien tiene `pets.cost.read`, también para quitarlo. */
const requireCostAccess = (ctx: HouseholdContext, input: UpdateServiceRecordInput) => {
  if (input.cost !== undefined) requirePermission(ctx, "pets.cost.read");
};

const assertEnd = (startDate: PlainDate, endDate: PlainDate | null) => {
  if (endDate !== null && endDate < startDate) throw invalid("endDate", "Termina antes de empezar");
};

/** Lo que se reserva empieza cuando se diga; lo demás se apunta cuando ya se ha pagado. */
const startOf = (ctx: HouseholdContext, kind: PetServiceKind, startDate: PlainDate | undefined): PlainDate => (startDate !== undefined && isReservable(kind) ? startDate : doneDay(ctx, startDate, "startDate"));

/** El coste lleva la fecha en que se PAGÓ, nunca futura: la dicha, la del servicio o, de una reserva, hoy. */
const paidDay = (ctx: HouseholdContext, startDate: PlainDate): PlainDate => (startDate > todayOf(ctx) ? todayOf(ctx) : startDate);
const paidCost = (ctx: HouseholdContext, cost: CostInput | null | undefined): CostInput | null | undefined => (cost?.date === undefined ? cost : { ...cost, date: doneDay(ctx, cost.date, "cost.date") });

/** ¿Es `input` el alta que ya guardó `row`? Lo que no se envió no cuenta. */
function isSameCreation(row: ServiceRow, input: In["serviceRecords"]["create"]): boolean {
  if (row.kind !== input.kind || row.title !== input.title || row.policyId !== (input.policyId ?? null)) return false;
  if (input.petId !== undefined && row.petId !== input.petId) return false;
  if (input.startDate !== undefined && row.startDate !== input.startDate) return false;
  return row.endDate === (input.endDate ?? null) && row.contactId === (input.contactId ?? null) && row.notes === (input.notes ?? null);
}

/** El gasto dice el tipo de servicio, no el título: es texto libre y en Gastos lo lee todo el hogar. */
async function costOf(tx: TenantDb, row: Pick<ServiceRow, "id" | "petId" | "policyId">, kind: PetServiceKind, t: Translate): Promise<CostOf> {
  const service = t(`pets.serviceKind.${kind}`);
  if (row.petId === null) return { type: "serviceRecord", id: row.id, subject: refOf("insurancePolicy", row.policyId ?? ""), description: t("pets.cost.sharedService", { service }) };
  const pet = await petQuery(tx).where("id", "=", row.petId).executeTakeFirstOrThrow();
  return { type: "serviceRecord", id: row.id, subject: refOf("pet", pet.id), description: t("pets.cost.service", { service, pet: pet.name }) };
}

/** De quién es el pago de una prima: de la mascota indicada o, sin ella, de la única que cubre la póliza (`null` si cubre a varias). */
async function lockPolicyPet(tx: TenantDb, policyId: string, petId: string | undefined): Promise<string | null> {
  const locked = await lockPolicy(tx, policyId);
  if (!locked) throw notFound("Póliza");
  if (petId === undefined) return locked.petIds.length === 1 ? (locked.petIds[0] ?? null) : null;
  if (!locked.petIds.includes(petId)) throw invalid("petId", "Esa póliza no cubre a la mascota");
  return petId;
}

export async function createService(ctx: HouseholdContext, input: In["serviceRecords"]["create"], t: Translate): Promise<Out["serviceRecords"]["create"]> {
  requirePermission(ctx, "pets.supply.manage");
  requireCostAccess(ctx, input);
  const { policyId } = input;
  if (policyId === undefined && input.petId === undefined) throw invalid("petId", "Indica la mascota o la póliza");
  if (policyId !== undefined) {
    requirePermission(ctx, "pets.insurance.read");
    if (input.kind !== "INSURANCE_PREMIUM") throw invalid("kind", "De una póliza solo se paga la prima");
  }
  const startDate = startOf(ctx, input.kind, input.startDate);
  const cost = paidCost(ctx, input.cost);
  const endDate = input.endDate ?? null;
  assertEnd(startDate, endDate);
  const find = async (db: TenantDb, id: string) => {
    const row = await serviceQuery(db).where("id", "=", id).executeTakeFirst();
    if (!row) return null;
    const saved = await detail({ ...ctx, db }, id, t);
    if (!isSameCreation(row, { ...input, ...(input.startDate === undefined ? {} : { startDate }) }) || !isSamePayment(ctx, saved, { ...input, cost })) throw alreadySaved();
    return saved;
  };
  const create = async (tx: TenantDb) => {
    const inside = { ...ctx, db: tx };
    // El último recibo puede llegar después de que la mascota se haya ido: con póliza no se exige que siga en casa.
    const petId = policyId === undefined ? (await lockCurrentPet(tx, input.petId as string)).id : await lockPolicyPet(tx, policyId, input.petId);
    if (input.contactId) await assertContact(inside, input.contactId);
    const row = { id: input.id ?? createId(), petId, policyId: policyId ?? null };
    await tx
      .insertInto("pets_service_record")
      .values({ ...row, kind: input.kind, title: input.title, startDate, endDate, contactId: input.contactId ?? null, notes: input.notes ?? null, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
      .execute();
    // Antes que el coste: su gasto nace ya con el ticket.
    await setAttachments(ctx, tx, refOf("serviceRecord", row.id), { receipt: input.receiptAttachmentIds });
    const written = await syncCost(ctx, tx, { of: await costOf(tx, row, input.kind, t), dateBefore: null, date: paidDay(ctx, startDate), input: cost }, t);
    return detail(inside, row.id, t, written.cost);
  };
  return createOnce(ctx, { id: input.id, pkey: "pets_service_record_pkey", find, create });
}

/** El servicio, con su mascota o su póliza bloqueadas. */
async function lockService(tx: TenantDb, id: string): Promise<ServiceRow> {
  const found = await serviceOf(tx, id);
  if (found.petId !== null) await lockPet(tx, found.petId);
  else if (found.policyId !== null) await lockPolicy(tx, found.policyId);
  return serviceOf(tx, id);
}

export async function updateService(ctx: HouseholdContext, input: In["serviceRecords"]["update"], t: Translate): Promise<Out["serviceRecords"]["update"]> {
  requirePermission(ctx, "pets.supply.manage");
  requireCostAccess(ctx, input);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const row = await lockService(tx, input.serviceRecordId);
    const { householdId: _householdId, serviceRecordId: _id, cost, receiptAttachmentIds, ...fields } = input;
    const kind = fields.kind ?? row.kind;
    if (row.policyId !== null && kind !== "INSURANCE_PREMIUM") throw invalid("kind", "De una póliza solo se paga la prima");
    const isSameDay = kind === row.kind && (fields.startDate === undefined || fields.startDate === row.startDate);
    const startDate = isSameDay ? row.startDate : startOf(ctx, kind, fields.startDate ?? row.startDate);
    const endDate = fields.endDate === undefined ? row.endDate : fields.endDate;
    assertEnd(startDate, endDate);
    if (row.cancelledOn !== null && (kind !== row.kind || startDate !== row.startDate || endDate !== row.endDate)) throw serviceCancelled();
    if (fields.contactId && fields.contactId !== row.contactId) await assertContact(inside, fields.contactId);
    const changes = changedFields(row, { ...fields, startDate });
    const files = await setAttachments(ctx, tx, refOf("serviceRecord", row.id), { receipt: receiptAttachmentIds });
    if (files || Object.keys(changes).length > 0) await tx.updateTable("pets_service_record").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    // Mover una reserva no mueve el día en que se pagó; corregir el día de algo ya hecho, sí.
    const isBooking = row.startDate > todayOf(ctx) || startDate > todayOf(ctx);
    const date = paidDay(ctx, startDate);
    const written = await syncCost(ctx, tx, { of: await costOf(tx, row, kind, t), dateBefore: isBooking ? date : row.startDate, date, input: paidCost(ctx, cost) }, t);
    return detail(inside, row.id, t, written.cost);
  });
}

/** Cancela una reserva que aún no ha empezado: sale de la agenda y se queda en la lista. Repetirlo no cambia nada. */
export async function cancelService(ctx: HouseholdContext, input: In["serviceRecords"]["cancel"], t: Translate): Promise<Out["serviceRecords"]["cancel"]> {
  requirePermission(ctx, "pets.supply.manage");
  if (input.refunded) requirePermission(ctx, "pets.cost.read");
  return ctx.db.transaction(async (tx) => {
    const row = await lockService(tx, input.serviceRecordId);
    if (row.cancelledOn === null) {
      const today = todayOf(ctx);
      if (!isCancellable(row, today)) throw serviceNotCancellable();
      await tx.updateTable("pets_service_record").set({ cancelledOn: today, updatedAt: ctx.now }).where("id", "=", row.id).execute();
      if (input.refunded) await dropCost(ctx, tx, "serviceRecord", row.id, true);
    }
    return detail({ ...ctx, db: tx }, row.id, t);
  });
}

/**
 * Borra unos servicios con sus costes y sus ficheros. Todos los orígenes antes que ningún gasto, como quien
 * edita uno en Gastos. Sus documentos los borra después quien llama, con `removeDocumentsOf`.
 */
export async function dropServices(ctx: HouseholdContext, tx: TenantDb, ids: readonly string[], deleteExpense: boolean | undefined): Promise<void> {
  if (ids.length === 0) return;
  await tx.selectFrom("pets_service_record").select("id").where("id", "in", [...ids]).orderBy("id").forUpdate().execute();
  const refs = [...ids].sort().map((id) => refOf("serviceRecord", id));
  for (const ref of refs) await lockCostSource(tx, ref);
  for (const ref of refs) await dropCost(ctx, tx, "serviceRecord", ref.entityId, deleteExpense);
  await releaseAttachments(ctx, tx, refs);
  await tx.deleteFrom("pets_service_record").where("id", "in", [...ids]).execute();
}

export async function removeService(ctx: HouseholdContext, input: In["serviceRecords"]["remove"], _t: Translate): Promise<Out["serviceRecords"]["remove"]> {
  requirePermission(ctx, "pets.supply.manage");
  await ctx.db.transaction(async (tx) => {
    const row = await lockService(tx, input.serviceRecordId);
    await dropServices(ctx, tx, [row.id], input.deleteExpense === undefined ? undefined : String(input.deleteExpense) === "true");
    await removeDocumentsOf(ctx, tx, [refOf("serviceRecord", row.id)]);
  });
  return { id: input.serviceRecordId, deleted: true };
}
