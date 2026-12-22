import type { Vaccination } from "@fogarr/module-pets/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { documentCounts, releaseAttachments, removeDocumentsOf, setAttachments } from "./attachment-links";
import { refreshCarePlans } from "./care-plan-refresh";
import { canDeleteRecord, changedFields, contactRefs, doneDay, lockCurrentPet, lockPet, refOf, requireDeleteRecord, sourceOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { invalid, notFound } from "./errors";
import { assertLinks, attachmentIdsOf, planChange, planNames, sent } from "./health-support";

// Vacunas puestas (RF-MAS-20). Cumplen su pauta por ser la última, no por el orden en que se apuntan.

export const vaccinationQuery = (db: TenantDb) => db.selectFrom("pets_vaccination").selectAll();
type VaccinationRow = Awaited<ReturnType<ReturnType<typeof vaccinationQuery>["executeTakeFirstOrThrow"]>>;

const LATEST_FIRST = [
  { column: "administeredOn", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

export async function toVaccinations(ctx: HouseholdContext, rows: readonly VaccinationRow[]): Promise<Vaccination[]> {
  const [contact, plan, photos, papers] = await Promise.all([
    contactRefs(ctx, rows.map((row) => row.contactId)),
    planNames(ctx.db, rows.map((row) => row.carePlanId)),
    attachmentIdsOf(ctx, rows.map((row) => refOf("vaccination", row.id)), "photo"),
    documentCounts(ctx, "vaccination", rows),
  ]);
  return rows.map((row) => ({
    id: row.id,
    petId: row.petId,
    administeredOn: row.administeredOn,
    name: row.name,
    targets: row.targets,
    productName: row.productName,
    manufacturer: row.manufacturer,
    batchNumber: row.batchNumber,
    validUntilDate: row.validUntilDate,
    administeredBy: row.administeredBy,
    photoAttachmentIds: photos(refOf("vaccination", row.id)),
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
    documentCount: papers(row.id),
  }));
}

async function vaccinationOf(db: TenantDb, id: string): Promise<VaccinationRow> {
  const row = await vaccinationQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Vacuna");
  return row;
}
const view = async (ctx: HouseholdContext, id: string): Promise<Vaccination> => (await toVaccinations(ctx, [await vaccinationOf(ctx.db, id)]))[0] as Vaccination;

export async function listVaccinations(ctx: HouseholdContext, input: In["vaccinations"]["list"] & PageQuery, _t: Translate): Promise<Out["vaccinations"]["list"]> {
  requirePermission(ctx, "pets.health.read");
  let query = vaccinationQuery(ctx.db);
  if (input.petId !== undefined) query = query.where("petId", "=", input.petId);
  const page = toPage(await keysetPage(query, { table: "pets_vaccination", orderBy: LATEST_FIRST, query: input }).execute(), input, (row) => row);
  return { items: await toVaccinations(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getVaccination(ctx: HouseholdContext, input: In["vaccinations"]["get"], _t: Translate): Promise<Out["vaccinations"]["get"]> {
  requirePermission(ctx, "pets.health.read");
  return view(ctx, input.vaccinationId);
}

export const announceVaccination = (ctx: HouseholdContext, tx: TenantDb, event: "recorded" | "updated" | "deleted", pet: PetRow, vaccinationId: string, carePlanId: string | null, nextDueDate?: string | null) =>
  emit(
    ctx,
    `pets.vaccination.${event}`,
    { petId: pet.id, vaccinationId, ...(carePlanId === null ? {} : { carePlanId }), ...(nextDueDate ? { nextDueDate } : {}) },
    { tx, ref: refOf("vaccination", vaccinationId), summaryParams: { pet: pet.name } },
  );

export const assertValidity = (validUntil: string | null, doneOn: string) => {
  if (validUntil !== null && validUntil < doneOn) throw invalid("validUntilDate", "La validez termina antes de ponerla");
};

export async function createVaccination(ctx: HouseholdContext, input: In["vaccinations"]["create"], _t: Translate): Promise<Out["vaccinations"]["create"]> {
  requirePermission(ctx, "pets.health.create");
  const administeredOn = doneDay(ctx, input.administeredOn, "administeredOn");
  const validUntilDate = input.validUntilDate ?? null;
  assertValidity(validUntilDate, administeredOn);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pet = await lockCurrentPet(tx, input.petId);
    const links = { carePlanId: input.carePlanId ?? null, visitId: input.visitId ?? null, contactId: input.contactId ?? null };
    await assertLinks(inside, pet.id, "VACCINATION", links, null);
    const id = createId();
    await tx
      .insertInto("pets_vaccination")
      .values({
        id,
        petId: pet.id,
        administeredOn,
        name: input.name,
        targets: [...new Set(input.targets ?? [])],
        productName: input.productName ?? null,
        manufacturer: input.manufacturer ?? null,
        batchNumber: input.batchNumber ?? null,
        validUntilDate,
        ...links,
        administeredBy: input.administeredBy ?? null,
        notes: input.notes ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .execute();
    await setAttachments(ctx, tx, refOf("vaccination", id), { photo: input.photoAttachmentIds });
    const next = links.carePlanId === null ? null : (await refreshCarePlans(sourceOf(ctx, tx), pet, planChange(null, links.carePlanId, administeredOn))).get(links.carePlanId);
    await announceVaccination(ctx, tx, "recorded", pet, id, links.carePlanId, next);
    return view(inside, id);
  });
}

/** Corrige una vacuna, también la de una mascota que ya no está: es su historial. */
export async function updateVaccination(ctx: HouseholdContext, input: In["vaccinations"]["update"], _t: Translate): Promise<Out["vaccinations"]["update"]> {
  requirePermission(ctx, "pets.health.update");
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pet = await lockPet(tx, (await vaccinationOf(tx, input.vaccinationId)).petId);
    const row = await vaccinationOf(tx, input.vaccinationId);
    const wanted = {
      name: sent(input.name, row.name),
      administeredOn: input.administeredOn === undefined ? row.administeredOn : doneDay(ctx, input.administeredOn, "administeredOn"),
      productName: sent(input.productName, row.productName),
      manufacturer: sent(input.manufacturer, row.manufacturer),
      batchNumber: sent(input.batchNumber, row.batchNumber),
      validUntilDate: sent(input.validUntilDate, row.validUntilDate),
      administeredBy: sent(input.administeredBy, row.administeredBy),
      notes: sent(input.notes, row.notes),
      carePlanId: sent(input.carePlanId, row.carePlanId),
      visitId: sent(input.visitId, row.visitId),
      contactId: sent(input.contactId, row.contactId),
    };
    assertValidity(wanted.validUntilDate, wanted.administeredOn);
    await assertLinks(inside, pet.id, "VACCINATION", wanted, { ...row, kind: "VACCINATION" });
    const changes = changedFields(row, wanted);
    const targets = input.targets === undefined ? row.targets : [...new Set(input.targets)];
    const targetsChanged = JSON.stringify(targets) !== JSON.stringify(row.targets);
    const photos = await setAttachments(ctx, tx, refOf("vaccination", row.id), { photo: input.photoAttachmentIds });
    if (photos || targetsChanged || Object.keys(changes).length > 0) {
      await tx.updateTable("pets_vaccination").set({ ...changes, ...(targetsChanged ? { targets } : {}), updatedAt: ctx.now }).where("id", "=", row.id).execute();
      const next = await refreshCarePlans(sourceOf(ctx, tx), pet, planChange(row.carePlanId, wanted.carePlanId, wanted.administeredOn));
      await announceVaccination(ctx, tx, "updated", pet, row.id, wanted.carePlanId, next.get(wanted.carePlanId ?? ""));
    }
    return view(inside, row.id);
  });
}

/** Borra una vacuna. Su pauta vuelve a la vez anterior. */
export async function removeVaccination(ctx: HouseholdContext, input: In["vaccinations"]["remove"], _t: Translate): Promise<Out["vaccinations"]["remove"]> {
  requirePermission(ctx, "pets.health.delete");
  await ctx.db.transaction(async (tx) => {
    const pet = await lockPet(tx, (await vaccinationOf(tx, input.vaccinationId)).petId);
    const row = await vaccinationOf(tx, input.vaccinationId);
    requireDeleteRecord(ctx, row.createdByMemberId);
    await releaseAttachments(ctx, tx, [refOf("vaccination", row.id)]);
    await removeDocumentsOf(ctx, tx, [refOf("vaccination", row.id)]);
    await tx.deleteFrom("pets_vaccination").where("id", "=", row.id).execute();
    await refreshCarePlans(sourceOf(ctx, tx), pet, planChange(row.carePlanId, null, row.administeredOn));
    await announceVaccination(ctx, tx, "deleted", pet, row.id, row.carePlanId);
  });
  return { id: input.vaccinationId, deleted: true };
}
