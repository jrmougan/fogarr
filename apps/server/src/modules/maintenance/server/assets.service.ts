import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import { entityRefKey } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { ASSET_CATEGORY_KEYS, assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import { assetSpecSchema, type Asset, type AssetSummary, type CreateAssetInput } from "@fogarr/module-maintenance/domain/types";
import { warrantyStatus } from "@fogarr/module-maintenance/domain/warranty";
import { listForMany } from "@/core/attachments";
import { assertContact } from "@/core/contacts";
import { jsonb, toPage, type TenantDb } from "@/core/db";
import { removeAllocationsFor } from "@/core/costs";
import { archiveDocumentsFor, removeDocumentsFor, restoreDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { assetSearchText, findAsset, findAssetPage, lockAsset, type AssetFilter, type AssetRow } from "./assets.repo";
import { releaseAttachments, setAttachments } from "./attachment-links";
import { canReadCosts, contactRefs, holdContacts, sourceOf, todayOf } from "./common";
import { assetHasHistory, assetRetired, invalid } from "./errors";
import { costsOfAsset } from "./intervention-records";
import { moveIssuesOfAsset, syncAppointments } from "./issue-records";
import { assertRoom, usableProperty } from "./property-refs";
import { readSettings } from "./settings.service";
import { copyRecurringTasks, moveTasksOfAsset, nextTasksOfAssets, pauseTasksOfAsset, releaseTasksOfAsset, scheduleTemplates, settleTasksOfAsset, tasksOfAsset } from "./task-links";
import { insertWarranty, releaseWarranties, warrantiesOfAsset } from "./warranties.service";
import { syncWarrantyReminders } from "./warranty-reminders";

// Inventario (RF-MAN-05 a RF-MAN-12). Orden de bloqueo: elemento → vivienda → recordatorios.

type In = InferContractRouterInputs<typeof maintenanceContract>["assets"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["assets"];

const assetRef = (assetId: string) => ({ moduleId: "maintenance", entityType: "asset", entityId: assetId }) as const;

/** Con trabajos o incidencias no se borra: se retira (RF-MAN-12 a). */
async function hasHistory(db: TenantDb, assetId: string): Promise<boolean> {
  const intervention = await db.selectFrom("maintenance_intervention").select("id").where("assetId", "=", assetId).limit(1).executeTakeFirst();
  return intervention !== undefined || (await db.selectFrom("maintenance_issue").select("id").where("assetId", "=", assetId).limit(1).executeTakeFirst()) !== undefined;
}

// ---------------------------------------------------------------------------------------
// Lecturas

async function toSummaries(ctx: HouseholdContext, rows: readonly AssetRow[], t: Translate): Promise<AssetSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [warranties, { warrantySoonDays }, nextTasks, photos] = await Promise.all([
    ctx.db.selectFrom("maintenance_warranty").select(["assetId", "endDate"]).where("assetId", "in", ids).execute(),
    readSettings(ctx),
    nextTasksOfAssets(ctx, ids),
    listForMany(ctx, ids.map(assetRef), "photo"),
  ]);
  const today = todayOf(ctx);
  return rows.map((row) => ({
    id: row.id,
    propertyId: row.propertyId,
    propertyName: row.propertyName,
    roomId: row.roomId,
    roomName: row.roomName,
    kind: row.kind,
    categoryKey: row.categoryKey,
    categoryName: t(`maintenance.assetCategory.${assetCategory(row.categoryKey).key}`),
    name: row.name,
    brand: row.brand,
    model: row.model,
    status: row.status,
    warranty: warrantyStatus(warranties.filter((warranty) => warranty.assetId === row.id), today, warrantySoonDays),
    nextTask: nextTasks.get(row.id) ?? null,
    photoAttachmentId: photos.get(entityRefKey(assetRef(row.id)))?.[0]?.id ?? null,
  }));
}

export async function listAssets(ctx: HouseholdContext, input: AssetFilter, t: Translate): Promise<Out["list"]> {
  requirePermission(ctx, "maintenance.asset.read");
  const page = toPage(await findAssetPage(ctx.db, input), input, (row) => row);
  return { items: await toSummaries(ctx, page.items, t), nextCursor: page.nextCursor };
}

export async function getAsset(ctx: HouseholdContext, input: { assetId: string }, t: Translate): Promise<Out["get"]> {
  requirePermission(ctx, "maintenance.asset.read");
  const row = await findAsset(ctx.db, input.assetId);
  const [summaries, contact, warranties, tasks, costs, history, relatives] = await Promise.all([
    toSummaries(ctx, [row], t),
    contactRefs(ctx, [row.contactId]),
    warrantiesOfAsset(ctx, row.id),
    tasksOfAsset(ctx, row.id),
    costsOfAsset(ctx, row.id),
    hasHistory(ctx.db, row.id),
    ctx.db
      .selectFrom("maintenance_asset")
      .select(["id", "name", "replacesAssetId"])
      .where((eb) => eb.or([eb("replacesAssetId", "=", row.id), ...(row.replacesAssetId === null ? [] : [eb("id", "=", row.replacesAssetId)])]))
      .execute(),
  ]);
  const relative = (found: { id: string; name: string } | undefined) => (found ? { id: found.id, name: found.name } : null);
  return {
    ...(summaries[0] as AssetSummary),
    serialNumber: row.serialNumber,
    purchaseDate: row.purchaseDate,
    purchasePriceCents: canReadCosts(ctx) ? row.purchasePriceCents : null,
    currency: ctx.household.currency,
    purchasedFrom: row.purchasedFrom,
    contactId: row.contactId,
    contact: contact(row.contactId),
    installedOn: row.installedOn,
    expectedLifeYears: row.expectedLifeYears,
    manualUrl: row.manualUrl,
    specs: assetSpecSchema.array().catch([]).parse(row.specs),
    retiredOn: row.retiredOn,
    retiredReason: row.retiredReason,
    replaces: relative(relatives.find((other) => other.id === row.replacesAssetId)),
    replacedBy: relative(relatives.find((other) => other.replacesAssetId === row.id)),
    notes: row.notes,
    warranties,
    tasks,
    costs,
    hasHistory: history,
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  } satisfies Asset;
}

// ---------------------------------------------------------------------------------------
// Escrituras

const FIELDS = ["brand", "model", "serialNumber", "purchaseDate", "purchasePriceCents", "purchasedFrom", "contactId", "installedOn", "expectedLifeYears", "manualUrl", "notes"] as const;
type FieldValues = Pick<AssetRow, (typeof FIELDS)[number]>;
const sentFields = (input: { [K in keyof FieldValues]?: FieldValues[K] | undefined }) =>
  Object.fromEntries(FIELDS.filter((key) => input[key] !== undefined).map((key) => [key, input[key]])) as Partial<FieldValues>;

function requireWritable(ctx: HouseholdContext, input: { categoryKey?: string | undefined; purchasePriceCents?: number | null | undefined }): void {
  if (input.purchasePriceCents !== undefined) requirePermission(ctx, "maintenance.intervention.readCosts");
  if (input.categoryKey !== undefined && !ASSET_CATEGORY_KEYS.includes(input.categoryKey)) throw invalid("categoryKey", "Categoría desconocida");
}

const announce = (ctx: HouseholdContext, tx: TenantDb, event: "updated" | "deleted", asset: { id: string; name: string }) =>
  emit(ctx, `maintenance.asset.${event}`, { assetId: asset.id }, { tx, ref: assetRef(asset.id), summaryParams: { name: asset.name } });

/** El alta entera (ficha, adjuntos, garantía y tareas desde plantilla) en la transacción de quien llama. */
async function insertAsset(ctx: HouseholdContext, tx: TenantDb, input: CreateAssetInput, t: Translate, replacesAssetId: string | null = null): Promise<string> {
  const property = await usableProperty(ctx, tx, input.propertyId);
  const roomId = input.roomId ?? null;
  if (roomId !== null) await assertRoom(tx, roomId, property.id);
  if (input.contactId) await assertContact({ ...ctx, db: tx }, input.contactId);
  const id = createId();
  const categoryKey = input.categoryKey ?? "other";
  await tx
    .insertInto("maintenance_asset")
    .values({
      ...sentFields(input),
      id,
      propertyId: property.id,
      roomId,
      categoryKey,
      kind: input.kind ?? assetCategory(categoryKey).kind,
      name: input.name,
      specs: jsonb(input.specs ?? []),
      searchText: assetSearchText(input),
      replacesAssetId,
      createdByMemberId: ctx.member.id,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .execute();
  await setAttachments(ctx, tx, assetRef(id), { photo: input.photoAttachmentIds, invoice: input.invoiceAttachmentIds });
  await emit(ctx, "maintenance.asset.created", { assetId: id, propertyId: property.id, categoryKey }, { tx, ref: assetRef(id), summaryParams: { name: input.name } });
  if (input.warranty) {
    await insertWarranty(ctx, tx, { id, name: input.name }, input.warranty);
    await syncWarrantyReminders(sourceOf(ctx, tx), [id]);
  }
  if (input.scheduledTemplates && input.scheduledTemplates.length > 0) {
    requirePermission(ctx, "maintenance.task.create");
    await scheduleTemplates(ctx, tx, { id, propertyId: property.id, roomId }, input.scheduledTemplates, t);
  }
  return id;
}

export async function createAsset(ctx: HouseholdContext, input: In["create"], t: Translate): Promise<Out["create"]> {
  requirePermission(ctx, "maintenance.asset.create");
  requireWritable(ctx, input);
  const assetId = await ctx.db.transaction((tx) => insertAsset(ctx, tx, input, t));
  return getAsset(ctx, { assetId }, t);
}

/**
 * Cambia lo enviado. Con otra `propertyId` lo mueve con sus tareas, incidencias y garantías; sus intervenciones se
 * quedan en la vivienda donde se hicieron (RF-MAN-10 a). Un retirado se corrige, pero no se mueve;
 * enviar `status` lo devuelve al inventario, con sus tareas aún en pausa.
 */
export async function updateAsset(ctx: HouseholdContext, input: In["update"], t: Translate): Promise<Out["update"]> {
  requirePermission(ctx, "maintenance.asset.update");
  requireWritable(ctx, input);
  await ctx.db.transaction(async (tx) => {
    if (input.propertyId !== undefined) await holdContacts(tx);
    const row = await lockAsset(tx, input.assetId);
    const reviving = row.status === "RETIRED" && input.status !== undefined;
    const moving = input.propertyId !== undefined && input.propertyId !== row.propertyId;
    const propertyId = input.propertyId ?? row.propertyId;
    const roomId = input.roomId !== undefined ? input.roomId : moving ? null : row.roomId;
    if (row.status === "RETIRED" && !reviving && (moving || roomId !== row.roomId)) throw assetRetired();
    if (moving) await usableProperty(ctx, tx, propertyId);
    if (roomId !== null && (moving || roomId !== row.roomId)) await assertRoom(tx, roomId, propertyId);
    if (input.contactId && input.contactId !== row.contactId) await assertContact({ ...ctx, db: tx }, input.contactId);

    const next = { ...row, ...sentFields(input), name: input.name ?? row.name };
    const kind = input.kind ?? (input.categoryKey !== undefined && input.categoryKey !== row.categoryKey ? assetCategory(input.categoryKey).kind : row.kind);
    await tx
      .updateTable("maintenance_asset")
      .set({
        ...sentFields(input),
        name: next.name,
        propertyId,
        roomId,
        kind,
        ...(input.categoryKey === undefined ? {} : { categoryKey: input.categoryKey }),
        ...(input.specs === undefined ? {} : { specs: jsonb(input.specs) }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(reviving ? { retiredOn: null, retiredReason: null } : {}),
        searchText: assetSearchText(next),
        updatedAt: ctx.now,
      })
      .where("id", "=", row.id)
      .execute();
    if (reviving) {
      // Vuelve a estar en uso: ya no está «sustituido por» otro.
      await tx.updateTable("maintenance_asset").set({ replacesAssetId: null, updatedAt: ctx.now }).where("replacesAssetId", "=", row.id).execute();
    }
    await setAttachments(ctx, tx, assetRef(row.id), { photo: input.photoAttachmentIds, invoice: input.invoiceAttachmentIds });
    // Las incidencias se bloquean antes que las series de recordatorios, que ya toman las tareas y los documentos.
    const movedIssues = moving ? await moveIssuesOfAsset(ctx, tx, row.id, propertyId) : [];
    if (moving) await moveTasksOfAsset(ctx, tx, row.id, propertyId);
    if (reviving) await restoreDocumentsFor(ctx, assetRef(row.id), { tx });
    // El título del aviso lleva el nombre; mover o recuperar el elemento puede crearlo o quitarlo.
    if (moving || reviving || next.name !== row.name) await syncWarrantyReminders(sourceOf(ctx, tx), [row.id]);
    // Una vivienda archivada callaba sus citas; la nueva, no.
    await syncAppointments(sourceOf(ctx, tx), movedIssues);
    await announce(ctx, tx, "updated", next);
  });
  return getAsset(ctx, input, t);
}

/** Pausa sus tareas y cancela sus avisos; el historial, los costes y las garantías se conservan (RF-MAN-08 a). */
async function retire(ctx: HouseholdContext, tx: TenantDb, asset: { id: string; name: string }, input: { retiredOn: string; reason?: string | undefined }, replacedByAssetId?: string): Promise<void> {
  await pauseTasksOfAsset(ctx, tx, asset.id);
  await tx
    .updateTable("maintenance_asset")
    .set({ status: "RETIRED", retiredOn: input.retiredOn, retiredReason: input.reason ?? null, updatedAt: ctx.now })
    .where("id", "=", asset.id)
    .execute();
  await syncWarrantyReminders(sourceOf(ctx, tx), [asset.id]);
  await archiveDocumentsFor(ctx, assetRef(asset.id), { tx });
  await emit(
    ctx,
    "maintenance.asset.retired",
    { assetId: asset.id, retiredOn: input.retiredOn, ...(replacedByAssetId === undefined ? {} : { replacedByAssetId }) },
    { tx, ref: assetRef(asset.id), summaryParams: { name: asset.name } },
  );
}

export async function retireAsset(ctx: HouseholdContext, input: In["retire"], t: Translate): Promise<Out["retire"]> {
  requirePermission(ctx, "maintenance.asset.update");
  await ctx.db.transaction(async (tx) => {
    await holdContacts(tx);
    const row = await lockAsset(tx, input.assetId);
    if (row.status === "RETIRED") throw assetRetired();
    await retire(ctx, tx, row, input);
  });
  return getAsset(ctx, input, t);
}

/** El sustituto hereda vivienda, estancia y categoría salvo que se envíen, y las tareas si se pide (RF-MAN-11). */
export async function replaceAsset(ctx: HouseholdContext, input: In["replace"], t: Translate): Promise<Out["replace"]> {
  requirePermission(ctx, "maintenance.asset.create");
  requirePermission(ctx, "maintenance.asset.update");
  const { newAsset } = input;
  requireWritable(ctx, newAsset);
  const assetId = await ctx.db.transaction(async (tx) => {
    await holdContacts(tx);
    const old = await lockAsset(tx, input.assetId);
    if (old.status === "RETIRED") throw assetRetired();
    // Las tareas del viejo, antes que las series del núcleo que crea el alta (garantía, plantillas).
    await settleTasksOfAsset(ctx, tx, old.id);
    const propertyId = newAsset.propertyId ?? old.propertyId;
    const id = await insertAsset(
      ctx,
      tx,
      {
        ...newAsset,
        propertyId,
        roomId: newAsset.roomId !== undefined ? newAsset.roomId : propertyId === old.propertyId ? old.roomId : null,
        categoryKey: newAsset.categoryKey ?? old.categoryKey,
        kind: newAsset.kind ?? (newAsset.categoryKey === undefined ? old.kind : undefined),
      },
      t,
      old.id,
    );
    // Antes de retirar el viejo, que pausa las suyas.
    if (input.copyTasks) {
      requirePermission(ctx, "maintenance.task.create");
      await copyRecurringTasks(ctx, tx, old.id, id);
    }
    await retire(ctx, tx, old, input, id);
    return id;
  });
  return getAsset(ctx, { assetId }, t);
}

/** Copia la ficha sin número de serie, adjuntos, garantías, tareas ni historial (RF-MAN-10 b). */
export async function duplicateAsset(ctx: HouseholdContext, input: In["duplicate"], t: Translate): Promise<Out["duplicate"]> {
  requirePermission(ctx, "maintenance.asset.create");
  const assetId = await ctx.db.transaction(async (tx) => {
    const row = await findAsset(tx, input.assetId);
    return insertAsset(
      ctx,
      tx,
      {
        ...sentFields(row),
        serialNumber: null,
        // Quien no ve el precio tampoco lo copia.
        purchasePriceCents: canReadCosts(ctx) ? row.purchasePriceCents : null,
        name: row.name,
        propertyId: row.propertyId,
        roomId: row.roomId,
        categoryKey: row.categoryKey,
        kind: row.kind,
        specs: assetSpecSchema.array().catch([]).parse(row.specs),
      },
      t,
    );
  });
  return getAsset(ctx, { assetId }, t);
}

/** Solo sin trabajos ni incidencias (RF-MAN-12): se lleva garantías y tareas, y suelta lo que cuelga del núcleo. */
export async function removeAsset(ctx: HouseholdContext, input: In["remove"], _t: Translate): Promise<Out["remove"]> {
  requirePermission(ctx, "maintenance.asset.delete");
  await ctx.db.transaction(async (tx) => {
    await holdContacts(tx);
    const row = await lockAsset(tx, input.assetId);
    if (await hasHistory(tx, row.id)) throw assetHasHistory();
    const warranties = await tx.selectFrom("maintenance_warranty").select("id").where("assetId", "=", row.id).orderBy("id").execute();
    // Los gastos imputados a él se quedan en Gastos (RF-NUC-174). Antes que nada que tome las series
    // de recordatorios: borrar un gasto toma el coste y después las series de sus documentos.
    await removeAllocationsFor(ctx, assetRef(row.id), { tx });
    await releaseTasksOfAsset(ctx, tx, row.id);
    await releaseWarranties(ctx, tx, warranties.map((warranty) => warranty.id));
    await removeDocumentsFor(ctx, assetRef(row.id), { tx });
    await releaseAttachments(ctx, tx, [assetRef(row.id)]);
    await tx.deleteFrom("maintenance_asset").where("id", "=", row.id).execute();
    await announce(ctx, tx, "deleted", row);
  });
  return { id: input.assetId, deleted: true };
}
