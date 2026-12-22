import type { InsurancePolicy, UpdateInsurancePolicyInput } from "@fogarr/module-pets/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { assertContact } from "@/core/contacts";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { countDocumentsOf } from "@/core/documents";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { releaseAttachments, removeDocumentsOf, setAttachments } from "./attachment-links";
import { changedFields, contactRefs, isCurrent, lockIfExists, refOf, sourceOf, todayOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { closeReminder } from "./declare-reminder";
import { invalid, notFound, petNotActive } from "./errors";
import { attachmentIdsOf } from "./health-support";
import { emitPolicy, lockPolicy, policyQuery, settlePolicy, type LockedPolicy, type PolicyRow } from "./insurance-reminders";
import { policyKey } from "./reminder-keys";
import { dropServices } from "./service-records.service";

// Pólizas (RF-MAS-70 y RF-MAS-71). La prima es informativa: lo que se paga es un servicio
// (`service-records.service.ts`). La fecha y el aviso los pone al día `settlePolicy`.

const BY_STATUS = [
  { column: "status", direction: "asc" },
  { column: "insurerName", direction: "asc" },
  { column: "id", direction: "asc" },
] as const;

/** Los documentos que se van con cada póliza: los suyos y los de sus pagos compartidos, que se borran con ella. */
async function documentsLostWith(ctx: HouseholdContext, policyIds: readonly string[]): Promise<(id: string) => number> {
  if (!ctx.can("pets.insurance.manage")) return () => 0;
  const payments = await ctx.db.selectFrom("pets_service_record").select(["id", "policyId"]).where("policyId", "in", [...policyIds]).where("petId", "is", null).execute();
  const [own, paid] = [await countDocumentsOf(ctx.db, refOf("insurancePolicy", ""), policyIds), await countDocumentsOf(ctx.db, refOf("serviceRecord", ""), payments.map((row) => row.id))];
  return (id) => payments.filter((row) => row.policyId === id).reduce((sum, row) => sum + (paid.get(row.id) ?? 0), own.get(id) ?? 0);
}

async function toPolicies(ctx: HouseholdContext, rows: readonly PolicyRow[]): Promise<InsurancePolicy[]> {
  if (rows.length === 0) return [];
  const [contact, documents, pets, papers] = await Promise.all([
    contactRefs(ctx, rows.map((row) => row.insurerContactId)),
    attachmentIdsOf(ctx, rows.map((row) => refOf("insurancePolicy", row.id)), "document"),
    ctx.db
      .selectFrom("pets_insurance_policy_pet")
      .innerJoin("pets_pet", "pets_pet.id", "pets_insurance_policy_pet.petId")
      .select(["pets_insurance_policy_pet.policyId", "pets_pet.id", "pets_pet.name"])
      .where("pets_insurance_policy_pet.policyId", "in", rows.map((row) => row.id))
      .orderBy("pets_pet.name")
      .orderBy("pets_pet.id")
      .execute(),
    documentsLostWith(ctx, rows.map((row) => row.id)),
  ]);
  const amounts = ctx.can("pets.cost.read");
  const canManage = ctx.can("pets.insurance.manage");
  return rows.map((row) => ({
    id: row.id,
    insurerName: row.insurerName,
    insurerContactId: row.insurerContactId,
    insurerContact: contact(row.insurerContactId),
    policyNumber: row.policyNumber,
    type: row.type,
    startDate: row.startDate,
    renewalDate: row.renewalDate,
    premiumCents: amounts ? row.premiumCents : null,
    paymentFrequency: row.paymentFrequency,
    coverageLimitCents: amounts ? row.coverageLimitCents : null,
    deductibleCents: amounts ? row.deductibleCents : null,
    claimsPhone: row.claimsPhone,
    autoRenews: row.autoRenews,
    status: row.status,
    notes: row.notes,
    pets: pets.filter((pet) => pet.policyId === row.id).map(({ id, name }) => ({ id, name })),
    documentAttachmentIds: documents(refOf("insurancePolicy", row.id)),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: canManage,
    canDelete: canManage,
    documentCount: papers(row.id),
  }));
}

async function view(ctx: HouseholdContext, id: string): Promise<InsurancePolicy> {
  const row = await policyQuery(ctx.db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Póliza");
  return (await toPolicies(ctx, [row]))[0] as InsurancePolicy;
}

export async function listPolicies(ctx: HouseholdContext, input: In["insurancePolicies"]["list"] & PageQuery, _t: Translate): Promise<Out["insurancePolicies"]["list"]> {
  requirePermission(ctx, "pets.insurance.read");
  const { petId, status } = input;
  let query = policyQuery(ctx.db);
  if (petId !== undefined) query = query.where("id", "in", (eb) => eb.selectFrom("pets_insurance_policy_pet").select("policyId").where("petId", "=", petId));
  if (status !== undefined) query = query.where("status", "=", status);
  const page = toPage(await keysetPage(query, { table: "pets_insurance_policy", orderBy: BY_STATUS, query: input }).execute(), input, (row) => row);
  return { items: await toPolicies(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getPolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["get"], _t: Translate): Promise<Out["insurancePolicies"]["get"]> {
  requirePermission(ctx, "pets.insurance.read");
  return view(ctx, input.policyId);
}

// ---------------------------------------------------------------------------------------
// Escrituras

/** Los importes los escribe quien los ve: a los demás les llegan vacíos y los borrarían al guardar. */
function requireAmounts(ctx: HouseholdContext, input: UpdateInsurancePolicyInput): void {
  if (input.premiumCents !== undefined || input.coverageLimitCents !== undefined || input.deductibleCents !== undefined) requirePermission(ctx, "pets.cost.read");
}

function assertDates(startDate: PlainDate | null, renewalDate: PlainDate | null): void {
  if (startDate !== null && renewalDate !== null && renewalDate < startDate) throw invalid("renewalDate", "La póliza se renueva antes de empezar");
}

const link = (ctx: HouseholdContext, tx: TenantDb, policyId: string, petIds: readonly string[]) =>
  tx.insertInto("pets_insurance_policy_pet").values(petIds.map((petId) => ({ id: createId(), policyId, petId, createdAt: ctx.now, updatedAt: ctx.now }))).execute();

export async function createPolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["create"], _t: Translate): Promise<Out["insurancePolicies"]["create"]> {
  requirePermission(ctx, "pets.insurance.manage");
  requireAmounts(ctx, input);
  const startDate = input.startDate ?? null;
  const renewalDate = input.renewalDate ?? null;
  assertDates(startDate, renewalDate);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pets: PetRow[] = [];
    for (const petId of [...new Set(input.petIds)].sort()) {
      const pet = await lockIfExists(tx, petId);
      if (!pet) throw notFound("Mascota");
      if (!isCurrent(pet)) throw petNotActive();
      pets.push(pet);
    }
    if (input.insurerContactId) await assertContact(inside, input.insurerContactId);
    const id = createId();
    await tx
      .insertInto("pets_insurance_policy")
      .values({
        id,
        insurerName: input.insurerName,
        insurerContactId: input.insurerContactId ?? null,
        policyNumber: input.policyNumber ?? null,
        type: input.type,
        startDate,
        renewalDate,
        premiumCents: input.premiumCents ?? null,
        paymentFrequency: input.paymentFrequency ?? null,
        coverageLimitCents: input.coverageLimitCents ?? null,
        deductibleCents: input.deductibleCents ?? null,
        claimsPhone: input.claimsPhone ?? null,
        autoRenews: input.autoRenews ?? true,
        status: input.status ?? "ACTIVE",
        notes: input.notes ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .execute();
    await link(ctx, tx, id, pets.map((pet) => pet.id));
    await setAttachments(ctx, tx, refOf("insurancePolicy", id), { document: input.documentAttachmentIds });
    const source = sourceOf(ctx, tx);
    await emitPolicy(source, "created", id, pets);
    await settlePolicy(source, id);
    return view(inside, id);
  });
}

async function lockForWrite(tx: TenantDb, policyId: string, alsoPetIds?: readonly string[]): Promise<LockedPolicy> {
  const locked = await lockPolicy(tx, policyId, alsoPetIds);
  if (!locked) throw notFound("Póliza");
  return locked;
}

export async function updatePolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["update"], _t: Translate): Promise<Out["insurancePolicies"]["update"]> {
  requirePermission(ctx, "pets.insurance.manage");
  requireAmounts(ctx, input);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const { policy, petIds, pets } = await lockForWrite(tx, input.policyId, input.petIds);
    const wanted = input.petIds === undefined ? petIds : [...new Set(input.petIds)].sort();
    const added = wanted.filter((id) => !petIds.includes(id));
    const removed = petIds.filter((id) => !wanted.includes(id));
    for (const id of added) {
      const pet = pets.get(id);
      if (!pet) throw notFound("Mascota");
      if (!isCurrent(pet)) throw invalid("petIds", "Una de las mascotas ya no está en casa");
    }
    if (input.insurerContactId && input.insurerContactId !== policy.insurerContactId) await assertContact(inside, input.insurerContactId);
    const { householdId: _householdId, policyId: _policyId, petIds: _petIds, documentAttachmentIds, ...fields } = input;
    const changes = changedFields(policy, fields);
    if ("startDate" in changes || "renewalDate" in changes) {
      const startDate = changes.startDate === undefined ? policy.startDate : changes.startDate;
      const renewalDate = changes.renewalDate === undefined ? policy.renewalDate : changes.renewalDate;
      assertDates(startDate, renewalDate);
      // Una vencida a la que se le pone una fecha por venir vuelve a estar vigente.
      if (policy.status === "EXPIRED" && input.status === undefined && changes.renewalDate && changes.renewalDate >= todayOf(ctx)) changes.status = "ACTIVE";
    }
    const files = await setAttachments(ctx, tx, refOf("insurancePolicy", policy.id), { document: documentAttachmentIds });
    if (Object.keys(changes).length > 0 || files || added.length + removed.length > 0) {
      if (removed.length > 0) await tx.deleteFrom("pets_insurance_policy_pet").where("policyId", "=", policy.id).where("petId", "in", removed).execute();
      if (added.length > 0) await link(ctx, tx, policy.id, added);
      await tx.updateTable("pets_insurance_policy").set({ ...changes, updatedAt: ctx.now }).where("id", "=", policy.id).execute();
      const source = sourceOf(ctx, tx);
      await emitPolicy(source, "updated", policy.id, wanted.flatMap((id) => pets.get(id) ?? []));
      await settlePolicy(source, policy.id);
    }
    return view(inside, policy.id);
  });
}

/**
 * «Renovada»: da por hecho el aviso y mueve la fecha un año, o a la enviada. Con la fecha enviada, repetirlo
 * no hace nada.
 */
export async function renewPolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["renew"], _t: Translate): Promise<Out["insurancePolicies"]["renew"]> {
  requirePermission(ctx, "pets.insurance.manage");
  return ctx.db.transaction(async (tx) => {
    const { policy, petIds, pets } = await lockForWrite(tx, input.policyId);
    if (policy.status === "CANCELLED") throw invalid("status", "La póliza está cancelada");
    const renewalDate = input.renewalDate ?? (policy.renewalDate === null ? null : addToPlainDate(policy.renewalDate, { years: 1 }));
    if (renewalDate === null) throw invalid("renewalDate", "Indica hasta cuándo se renueva");
    if (policy.renewalDate !== null && renewalDate < policy.renewalDate) throw invalid("renewalDate", "La renovación no puede ser anterior a la que tenía");
    assertDates(policy.startDate, renewalDate);
    if (renewalDate !== policy.renewalDate) {
      const source = sourceOf(ctx, tx);
      await closeReminder(source, policyKey(policy.id), todayOf(ctx));
      await tx.updateTable("pets_insurance_policy").set({ renewalDate, status: "ACTIVE", updatedAt: ctx.now }).where("id", "=", policy.id).execute();
      await emitPolicy(source, "updated", policy.id, petIds.flatMap((id) => pets.get(id) ?? []));
      await settlePolicy(source, policy.id);
    }
    return view({ ...ctx, db: tx }, policy.id);
  });
}

/** Los pagos que son solo de una póliza: los que no se apuntaron a ninguna mascota. */
export const sharedPaymentsOf = async (tx: TenantDb, policyIds: readonly string[]): Promise<string[]> =>
  policyIds.length === 0 ? [] : (await tx.selectFrom("pets_service_record").select("id").where("policyId", "in", [...policyIds]).where("petId", "is", null).orderBy("id").execute()).map((row) => row.id);

/** Borra unas pólizas bloqueadas con sus ficheros, documentos y avisos. Sus pagos compartidos, antes. */
export async function dropPolicies(ctx: HouseholdContext, tx: TenantDb, policyIds: readonly string[]): Promise<void> {
  if (policyIds.length === 0) return;
  const refs = policyIds.map((id) => refOf("insurancePolicy", id));
  await releaseAttachments(ctx, tx, refs);
  await tx.deleteFrom("pets_insurance_policy").where("id", "in", [...policyIds]).execute();
  await removeDocumentsOf(ctx, tx, refs);
  for (const ref of refs) await cancelForFrom(sourceOf(ctx, tx), ref);
}

/**
 * Borra una póliza. Los pagos de una mascota se quedan en ella, sin póliza; los compartidos no tendrían
 * dónde verse y se borran. Sus gastos se conservan siempre.
 */
export async function removePolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["remove"], _t: Translate): Promise<Out["insurancePolicies"]["remove"]> {
  requirePermission(ctx, "pets.insurance.manage");
  await ctx.db.transaction(async (tx) => {
    const { policy } = await lockForWrite(tx, input.policyId);
    const payments = await sharedPaymentsOf(tx, [policy.id]);
    await dropServices(ctx, tx, payments, false);
    await dropPolicies(ctx, tx, [policy.id]);
    await removeDocumentsOf(ctx, tx, payments.map((id) => refOf("serviceRecord", id)));
  });
  return { id: input.policyId, deleted: true };
}
