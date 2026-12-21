import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import type { CreateWarrantyInput, Warranty } from "@fogarr/module-maintenance/domain/types";
import { warrantyStatus } from "@fogarr/module-maintenance/domain/warranty";
import { createId } from "@fogarr/core/lib/ids";
import { assertContact } from "@/core/contacts";
import type { TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { lockAsset } from "./assets.repo";
import { releaseAttachments, setAttachments } from "./attachment-links";
import { contactRefs, sourceOf, todayOf } from "./common";
import { invalid, notFound } from "./errors";
import { usableAsset } from "./property-refs";
import { readSettings } from "./settings.service";
import { syncWarrantyReminders, warrantyRef } from "./warranty-reminders";

// Garantías de un elemento (RF-MAN-13 a RF-MAN-15).

type In = InferContractRouterInputs<typeof maintenanceContract>["warranties"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["warranties"];

const selectWarranties = (db: TenantDb) => db.selectFrom("maintenance_warranty").selectAll();
type WarrantyRow = Awaited<ReturnType<ReturnType<typeof selectWarranties>["executeTakeFirstOrThrow"]>>;

async function toWarranties(ctx: HouseholdContext, rows: readonly WarrantyRow[]): Promise<Warranty[]> {
  if (rows.length === 0) return [];
  const [{ warrantySoonDays }, contact] = await Promise.all([readSettings(ctx), contactRefs(ctx, rows.map((row) => row.contactId))]);
  const today = todayOf(ctx);
  return rows.map((row) => ({
    id: row.id,
    assetId: row.assetId,
    kind: row.kind,
    startDate: row.startDate,
    endDate: row.endDate,
    status: warrantyStatus([row], today, warrantySoonDays).status,
    contactId: row.contactId,
    contact: contact(row.contactId),
    reference: row.reference,
    coverage: row.coverage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** Las de un elemento, la que termina más tarde primero. */
export async function warrantiesOfAsset(ctx: HouseholdContext, assetId: string): Promise<Warranty[]> {
  return toWarranties(ctx, await selectWarranties(ctx.db).where("assetId", "=", assetId).orderBy("endDate", "desc").orderBy("id").execute());
}

function assertDates(startDate: string, endDate: string): void {
  if (endDate < startDate) throw invalid("endDate", "La garantía no puede terminar antes de empezar");
}

/**
 * Inserta una garantía con su certificado y la anuncia, en la transacción de quien llama, que ya ha
 * comprobado el elemento y pondrá al día los avisos (`syncWarrantyReminders`).
 */
export async function insertWarranty(ctx: HouseholdContext, tx: TenantDb, asset: { id: string; name: string }, input: CreateWarrantyInput): Promise<string> {
  assertDates(input.startDate, input.endDate);
  if (input.contactId) await assertContact({ ...ctx, db: tx }, input.contactId);
  const id = createId();
  await tx
    .insertInto("maintenance_warranty")
    .values({
      id,
      assetId: asset.id,
      kind: input.kind ?? "LEGAL",
      startDate: input.startDate,
      endDate: input.endDate,
      contactId: input.contactId ?? null,
      reference: input.reference ?? null,
      coverage: input.coverage ?? null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .execute();
  await setAttachments(ctx, tx, warrantyRef(id), { document: input.attachmentIds });
  await announce(ctx, tx, { id, assetId: asset.id, endDate: input.endDate }, asset.name);
  return id;
}

const announce = (ctx: HouseholdContext, tx: TenantDb, warranty: { id: string; assetId: string; endDate: string }, name: string) =>
  emit(ctx, "maintenance.warranty.recorded", { warrantyId: warranty.id, assetId: warranty.assetId, endDate: warranty.endDate }, { tx, ref: warrantyRef(warranty.id), summaryParams: { name } });

export async function getWarranty(ctx: HouseholdContext, input: { warrantyId: string }, _t: Translate): Promise<Out["get"]> {
  requirePermission(ctx, "maintenance.asset.read");
  const row = await selectWarranties(ctx.db).where("id", "=", input.warrantyId).executeTakeFirst();
  if (!row) throw notFound("Garantía");
  return (await toWarranties(ctx, [row]))[0] as Warranty;
}

export async function createWarranty(ctx: HouseholdContext, input: In["create"], t: Translate): Promise<Out["create"]> {
  requirePermission(ctx, "maintenance.asset.update");
  const warrantyId = await ctx.db.transaction(async (tx) => {
    const asset = await usableAsset(ctx, tx, input.assetId);
    const id = await insertWarranty(ctx, tx, asset, input);
    await syncWarrantyReminders(sourceOf(ctx, tx), [asset.id]);
    return id;
  });
  return getWarranty(ctx, { warrantyId }, t);
}

/** La garantía y su elemento, con el elemento bloqueado. */
async function lockWarranty(tx: TenantDb, warrantyId: string) {
  const found = await tx.selectFrom("maintenance_warranty").select("assetId").where("id", "=", warrantyId).executeTakeFirst();
  if (!found) throw notFound("Garantía");
  const asset = await lockAsset(tx, found.assetId);
  const warranty = await selectWarranties(tx).where("id", "=", warrantyId).executeTakeFirst();
  if (!warranty) throw notFound("Garantía");
  return { asset, warranty };
}

/** Cambiar la fecha de fin mueve el mismo aviso (RF-MAN-15 b). */
export async function updateWarranty(ctx: HouseholdContext, input: In["update"], t: Translate): Promise<Out["update"]> {
  requirePermission(ctx, "maintenance.asset.update");
  await ctx.db.transaction(async (tx) => {
    const { asset, warranty } = await lockWarranty(tx, input.warrantyId);
    const { kind = warranty.kind, startDate = warranty.startDate, endDate = warranty.endDate, contactId = warranty.contactId, reference = warranty.reference, coverage = warranty.coverage } = input;
    assertDates(startDate, endDate);
    if (contactId !== null && contactId !== warranty.contactId) await assertContact({ ...ctx, db: tx }, contactId);
    await tx.updateTable("maintenance_warranty").set({ kind, startDate, endDate, contactId, reference, coverage, updatedAt: ctx.now }).where("id", "=", warranty.id).execute();
    await setAttachments(ctx, tx, warrantyRef(warranty.id), { document: input.attachmentIds });
    await syncWarrantyReminders(sourceOf(ctx, tx), [asset.id]);
    await announce(ctx, tx, { id: warranty.id, assetId: asset.id, endDate }, asset.name);
  });
  return getWarranty(ctx, input, t);
}

/** Antes de borrar una garantía: sus avisos, sus adjuntos y sus documentos. */
export async function releaseWarranties(ctx: HouseholdContext, tx: TenantDb, warrantyIds: readonly string[]): Promise<void> {
  const refs = warrantyIds.map(warrantyRef);
  for (const ref of refs) {
    await cancelForFrom(sourceOf(ctx, tx), ref);
    await removeDocumentsFor(ctx, ref, { tx });
  }
  await releaseAttachments(ctx, tx, refs);
}

export async function removeWarranty(ctx: HouseholdContext, input: In["remove"], _t: Translate): Promise<Out["remove"]> {
  requirePermission(ctx, "maintenance.asset.update");
  await ctx.db.transaction(async (tx) => {
    const { asset, warranty } = await lockWarranty(tx, input.warrantyId);
    await releaseWarranties(ctx, tx, [warranty.id]);
    await tx.deleteFrom("maintenance_warranty").where("id", "=", warranty.id).execute();
    // No hay evento propio de borrado: consta como un cambio del elemento.
    await emit(ctx, "maintenance.asset.updated", { assetId: asset.id }, { tx, ref: { moduleId: "maintenance", entityType: "asset", entityId: asset.id }, summaryParams: { name: asset.name } });
  });
  return { id: input.warrantyId, deleted: true };
}
