import type { PetServiceKind } from "@fogarr/module-pets/domain/enums";
import type { ServiceRecord, UpdateServiceRecordInput } from "@fogarr/module-pets/domain/types";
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
import { changedFields, contactRefs, doneDay, lockCurrentPet, lockPet, petQuery, refOf } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost, type CostOf } from "./cost-link";
import { invalid, notFound } from "./errors";
import { attachmentIdsOf } from "./health-support";
import { lockPolicy } from "./insurance-reminders";

// Servicios y otros gastos (RF-MAS-112) y el pago de una prima (RF-MAS-72). El importe vive en `core_cost`:
// se apunta a la mascota o, si la póliza cubre a varias, a la póliza.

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
  const startDate = doneDay(ctx, input.startDate, "startDate");
  const endDate = input.endDate ?? null;
  assertEnd(startDate, endDate);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    // El último recibo puede llegar después de que la mascota se haya ido: con póliza no se exige que siga en casa.
    const petId = policyId === undefined ? (await lockCurrentPet(tx, input.petId as string)).id : await lockPolicyPet(tx, policyId, input.petId);
    if (input.contactId) await assertContact(inside, input.contactId);
    const row = { id: createId(), petId, policyId: policyId ?? null };
    await tx
      .insertInto("pets_service_record")
      .values({ ...row, kind: input.kind, title: input.title, startDate, endDate, contactId: input.contactId ?? null, notes: input.notes ?? null, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
      .execute();
    // Antes que el coste: su gasto nace ya con el ticket.
    await setAttachments(ctx, tx, refOf("serviceRecord", row.id), { receipt: input.receiptAttachmentIds });
    const { cost } = await syncCost(ctx, tx, { of: await costOf(tx, row, input.kind, t), dateBefore: null, date: startDate, input: input.cost }, t);
    return detail(inside, row.id, t, cost);
  });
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
    const startDate = fields.startDate === undefined || fields.startDate === row.startDate ? row.startDate : doneDay(ctx, fields.startDate, "startDate");
    assertEnd(startDate, fields.endDate === undefined ? row.endDate : fields.endDate);
    if (fields.contactId && fields.contactId !== row.contactId) await assertContact(inside, fields.contactId);
    const changes = changedFields(row, { ...fields, startDate });
    const files = await setAttachments(ctx, tx, refOf("serviceRecord", row.id), { receipt: receiptAttachmentIds });
    if (files || Object.keys(changes).length > 0) await tx.updateTable("pets_service_record").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const written = await syncCost(ctx, tx, { of: await costOf(tx, row, kind, t), dateBefore: row.startDate, date: startDate, input: cost }, t);
    return detail(inside, row.id, t, written.cost);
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
