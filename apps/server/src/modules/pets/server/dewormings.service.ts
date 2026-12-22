import type { Deworming } from "@fogarr/module-pets/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { refreshCarePlans } from "./care-plan-refresh";
import { canDeleteRecord, changedFields, contactRefs, doneDay, lockCurrentPet, lockPet, refOf, requireDeleteRecord, sourceOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { invalid, notFound } from "./errors";
import { assertLinks, planChange, planNames, sent } from "./health-support";

// Desparasitaciones (RF-MAS-21). Una de las dos cosas a la vez (`BOTH`) cumple UNA pauta: la que se elija.

const dewormingQuery = (db: TenantDb) => db.selectFrom("pets_deworming").selectAll();
type DewormingRow = Awaited<ReturnType<ReturnType<typeof dewormingQuery>["executeTakeFirstOrThrow"]>>;

const LATEST_FIRST = [
  { column: "administeredOn", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

async function toDewormings(ctx: HouseholdContext, rows: readonly DewormingRow[]): Promise<Deworming[]> {
  const [contact, plan] = await Promise.all([contactRefs(ctx, rows.map((row) => row.contactId)), planNames(ctx.db, rows.map((row) => row.carePlanId))]);
  return rows.map((row) => ({
    id: row.id,
    petId: row.petId,
    administeredOn: row.administeredOn,
    type: row.type,
    productName: row.productName,
    form: row.form,
    weightGrams: row.weightGrams,
    protectedUntilDate: row.protectedUntilDate,
    visitId: row.visitId,
    contactId: row.contactId,
    contact: contact(row.contactId),
    notes: row.notes,
    carePlanId: row.carePlanId,
    carePlanName: plan(row.carePlanId),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: ctx.can("pets.health.update"),
    canDelete: canDeleteRecord(ctx, row.createdByMemberId),
  }));
}

async function dewormingOf(db: TenantDb, id: string): Promise<DewormingRow> {
  const row = await dewormingQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Desparasitación");
  return row;
}
const view = async (ctx: HouseholdContext, id: string): Promise<Deworming> => (await toDewormings(ctx, [await dewormingOf(ctx.db, id)]))[0] as Deworming;

export async function listDewormings(ctx: HouseholdContext, input: In["dewormings"]["list"] & PageQuery, _t: Translate): Promise<Out["dewormings"]["list"]> {
  requirePermission(ctx, "pets.health.read");
  let query = dewormingQuery(ctx.db);
  if (input.petId !== undefined) query = query.where("petId", "=", input.petId);
  const page = toPage(await keysetPage(query, { table: "pets_deworming", orderBy: LATEST_FIRST, query: input }).execute(), input, (row) => row);
  return { items: await toDewormings(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getDeworming(ctx: HouseholdContext, input: In["dewormings"]["get"], _t: Translate): Promise<Out["dewormings"]["get"]> {
  requirePermission(ctx, "pets.health.read");
  return view(ctx, input.dewormingId);
}

const announce = (ctx: HouseholdContext, tx: TenantDb, event: "recorded" | "updated" | "deleted", pet: PetRow, dewormingId: string, carePlanId: string | null, nextDueDate?: string | null) =>
  emit(
    ctx,
    `pets.deworming.${event}`,
    { petId: pet.id, dewormingId, ...(carePlanId === null ? {} : { carePlanId }), ...(nextDueDate ? { nextDueDate } : {}) },
    { tx, ref: refOf("deworming", dewormingId), summaryParams: { pet: pet.name } },
  );

const assertProtection = (protectedUntil: string | null, doneOn: string) => {
  if (protectedUntil !== null && protectedUntil < doneOn) throw invalid("protectedUntilDate", "La protección termina antes de darla");
};

export async function createDeworming(ctx: HouseholdContext, input: In["dewormings"]["create"], _t: Translate): Promise<Out["dewormings"]["create"]> {
  requirePermission(ctx, "pets.health.create");
  const administeredOn = doneDay(ctx, input.administeredOn, "administeredOn");
  const protectedUntilDate = input.protectedUntilDate ?? null;
  assertProtection(protectedUntilDate, administeredOn);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pet = await lockCurrentPet(tx, input.petId);
    const links = { carePlanId: input.carePlanId ?? null, visitId: input.visitId ?? null, contactId: input.contactId ?? null };
    await assertLinks(inside, pet.id, input.type, links, null);
    const id = createId();
    await tx
      .insertInto("pets_deworming")
      .values({
        id,
        petId: pet.id,
        administeredOn,
        type: input.type,
        productName: input.productName ?? null,
        form: input.form ?? null,
        weightGrams: input.weightGrams ?? null,
        protectedUntilDate,
        ...links,
        notes: input.notes ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .execute();
    const next = links.carePlanId === null ? null : (await refreshCarePlans(sourceOf(ctx, tx), pet, planChange(null, links.carePlanId, administeredOn))).get(links.carePlanId);
    await announce(ctx, tx, "recorded", pet, id, links.carePlanId, next);
    return view(inside, id);
  });
}

/** Corrige una desparasitación, también la de una mascota que ya no está: es su historial. */
export async function updateDeworming(ctx: HouseholdContext, input: In["dewormings"]["update"], _t: Translate): Promise<Out["dewormings"]["update"]> {
  requirePermission(ctx, "pets.health.update");
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pet = await lockPet(tx, (await dewormingOf(tx, input.dewormingId)).petId);
    const row = await dewormingOf(tx, input.dewormingId);
    const wanted = {
      type: sent(input.type, row.type),
      administeredOn: input.administeredOn === undefined ? row.administeredOn : doneDay(ctx, input.administeredOn, "administeredOn"),
      productName: sent(input.productName, row.productName),
      form: sent(input.form, row.form),
      weightGrams: sent(input.weightGrams, row.weightGrams),
      protectedUntilDate: sent(input.protectedUntilDate, row.protectedUntilDate),
      notes: sent(input.notes, row.notes),
      carePlanId: sent(input.carePlanId, row.carePlanId),
      visitId: sent(input.visitId, row.visitId),
      contactId: sent(input.contactId, row.contactId),
    };
    assertProtection(wanted.protectedUntilDate, wanted.administeredOn);
    await assertLinks(inside, pet.id, wanted.type, wanted, { ...row, kind: row.type });
    const changes = changedFields(row, wanted);
    if (Object.keys(changes).length > 0) {
      await tx.updateTable("pets_deworming").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
      const next = await refreshCarePlans(sourceOf(ctx, tx), pet, planChange(row.carePlanId, wanted.carePlanId, wanted.administeredOn));
      await announce(ctx, tx, "updated", pet, row.id, wanted.carePlanId, next.get(wanted.carePlanId ?? ""));
    }
    return view(inside, row.id);
  });
}

/** Borra una desparasitación. Su pauta vuelve a la vez anterior. */
export async function removeDeworming(ctx: HouseholdContext, input: In["dewormings"]["remove"], _t: Translate): Promise<Out["dewormings"]["remove"]> {
  requirePermission(ctx, "pets.health.delete");
  await ctx.db.transaction(async (tx) => {
    const pet = await lockPet(tx, (await dewormingOf(tx, input.dewormingId)).petId);
    const row = await dewormingOf(tx, input.dewormingId);
    requireDeleteRecord(ctx, row.createdByMemberId);
    await tx.deleteFrom("pets_deworming").where("id", "=", row.id).execute();
    await refreshCarePlans(sourceOf(ctx, tx), pet, planChange(row.carePlanId, null, row.administeredOn));
    await announce(ctx, tx, "deleted", pet, row.id, row.carePlanId);
  });
  return { id: input.dewormingId, deleted: true };
}
