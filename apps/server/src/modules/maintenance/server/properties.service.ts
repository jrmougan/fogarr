import type { PageQuery } from "@fogarr/core/contract";
import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import type { Property } from "@fogarr/module-maintenance/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import { removeAllocationsFor } from "@/core/costs";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { archiveDocumentsFor, removeDocumentsFor, restoreDocumentsFor } from "@/core/documents";
import { emit, type EmitOptions } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { releaseAttachments } from "./attachment-links";
import { holdContacts, sourceOf } from "./common";
import { syncContractReminders } from "./contract-records";
import { lockProperties, propertyRef } from "./default-property";
import { defaultPropertyRequired, invalid, isUniqueViolation, notFound, propertyArchived, propertyNotEmpty, roomNameTaken } from "./errors";
import { syncAppointments } from "./issue-records";
import { lockProperty, selectProperties, toProperties, type PropertyRow } from "./properties.repo";
import { assertRoomKind, ROOM_NAME_KEY } from "./rooms.service";
import { syncTasksOfProperty } from "./task-links";
import { syncWarrantyReminders } from "./warranty-reminders";

// Viviendas (RF-MAN-01, RF-MAN-02 y RF-MAN-04). Entre las activas hay siempre exactamente una por
// defecto: todo lo que la decide pasa por `lockProperties`, antes de bloquear ninguna fila.

type In = InferContractRouterInputs<typeof maintenanceContract>["properties"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["properties"];

const FIELDS = ["kind", "tenure", "addressLine", "postalCode", "city", "country", "cadastralRef", "builtYear", "surfaceM2", "notes"] as const;
const definedFields = <T extends object, K extends keyof T>(input: T, keys: readonly K[]) =>
  Object.fromEntries(keys.filter((key) => input[key] !== undefined).map((key) => [key, input[key]])) as { [P in K]?: Exclude<T[P], undefined> };

const announce = (ctx: HouseholdContext, tx: TenantDb, name: string, row: Pick<PropertyRow, "id" | "name">, options: EmitOptions = {}) =>
  emit(ctx, name, { propertyId: row.id }, { tx, ref: propertyRef(row.id), summaryParams: { name: row.name }, ...options });

export async function getProperty(ctx: HouseholdContext, input: { propertyId: string }, t: Translate): Promise<Property> {
  requirePermission(ctx, "maintenance.property.read");
  const row = await selectProperties(ctx.db).where("id", "=", input.propertyId).executeTakeFirst();
  if (!row) throw notFound("Vivienda");
  return (await toProperties(ctx.db, [row], t))[0] as Property;
}

export async function listProperties(ctx: HouseholdContext, input: PageQuery & { includeArchived?: boolean | undefined }, t: Translate): Promise<Out["list"]> {
  requirePermission(ctx, "maintenance.property.read");
  let query = selectProperties(ctx.db);
  if (input.includeArchived !== true) query = query.where("archivedAt", "is", null);
  const rows = await keysetPage(query, {
    table: "maintenance_property",
    orderBy: [
      { column: "sortOrder", direction: "asc" },
      { column: "id", direction: "asc" },
    ],
    query: input,
  }).execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toProperties(ctx.db, page.items, t), nextCursor: page.nextCursor };
}

export async function createProperty(ctx: HouseholdContext, input: In["create"], t: Translate): Promise<Out["create"]> {
  requirePermission(ctx, "maintenance.property.create");
  const rooms = input.rooms ?? [];
  for (const room of rooms) assertRoomKind(room.kindKey);
  const id = createId();
  try {
    await ctx.db.transaction(async (tx) => {
      await lockProperties(tx);
      const known = await tx.selectFrom("maintenance_property").select(["sortOrder", "isDefault", "archivedAt"]).execute();
      await tx
        .insertInto("maintenance_property")
        .values({
          id,
          name: input.name,
          ...definedFields(input, FIELDS),
          isDefault: !known.some((row) => row.isDefault && row.archivedAt === null),
          sortOrder: known.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1,
          createdByMemberId: ctx.member.id,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .execute();
      if (rooms.length > 0) {
        await tx
          .insertInto("maintenance_room")
          .values(rooms.map((room, index) => ({ id: createId(), propertyId: id, name: room.name, kindKey: room.kindKey ?? null, floor: room.floor ?? null, sortOrder: index, createdAt: ctx.now, updatedAt: ctx.now })))
          .execute();
      }
      await announce(ctx, tx, "maintenance.property.created", { id, name: input.name });
    });
  } catch (error) {
    throw isUniqueViolation(error, ROOM_NAME_KEY) ? roomNameTaken() : error;
  }
  return getProperty(ctx, { propertyId: id }, t);
}

export async function updateProperty(ctx: HouseholdContext, input: In["update"], t: Translate): Promise<Out["update"]> {
  requirePermission(ctx, "maintenance.property.update");
  const patch = definedFields(input, ["name", "sortOrder", ...FIELDS]);
  await ctx.db.transaction(async (tx) => {
    const row = await lockProperty(tx, input.propertyId);
    if (Object.keys(patch).length === 0) return;
    await tx.updateTable("maintenance_property").set({ ...patch, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    await announce(ctx, tx, "maintenance.property.updated", { id: row.id, name: input.name ?? row.name });
  });
  return getProperty(ctx, input, t);
}

/** Los avisos de lo que cuelga de una vivienda, tras archivarla o recuperarla. Antes que sus documentos, que toman ya las series del núcleo. */
async function syncReminders(ctx: HouseholdContext, tx: TenantDb, propertyId: string): Promise<void> {
  const source = sourceOf(ctx, tx);
  // Las filas, antes que las series del núcleo, que ya toma la sincronización de las tareas.
  const issues = await tx.selectFrom("maintenance_issue").select("id").where("propertyId", "=", propertyId).orderBy("id").forUpdate().execute();
  const contracts = await tx.selectFrom("maintenance_contract").select("id").where("propertyId", "=", propertyId).orderBy("id").forUpdate().execute();
  await syncTasksOfProperty(source, propertyId);
  const assets = await tx.selectFrom("maintenance_asset").select("id").where("propertyId", "=", propertyId).execute();
  await syncWarrantyReminders(source, assets.map((asset) => asset.id));
  await syncAppointments(source, issues.map((issue) => issue.id));
  await syncContractReminders(source, contracts.map((contract) => contract.id));
}

async function moveDefault(ctx: HouseholdContext, tx: TenantDb, propertyId: string): Promise<void> {
  // Primero se quita: el índice único parcial se comprueba fila a fila.
  await tx.updateTable("maintenance_property").set({ isDefault: false, updatedAt: ctx.now }).where("isDefault", "=", true).execute();
  await tx.updateTable("maintenance_property").set({ isDefault: true, updatedAt: ctx.now }).where("id", "=", propertyId).execute();
}

/** Sus tareas siguen activas: solo se cancelan los avisos (RF-MAN-02 e). Archivar dos veces es lo mismo que una. */
export async function archiveProperty(ctx: HouseholdContext, input: In["archive"], t: Translate): Promise<Out["archive"]> {
  requirePermission(ctx, "maintenance.property.update");
  await ctx.db.transaction(async (tx) => {
    await holdContacts(tx);
    await lockProperties(tx);
    const row = await lockProperty(tx, input.propertyId);
    if (row.archivedAt !== null) return;
    if (row.isDefault) {
      if (input.newDefaultPropertyId === undefined) throw defaultPropertyRequired();
      const next = await selectProperties(tx).where("id", "=", input.newDefaultPropertyId).executeTakeFirst();
      if (!next || next.id === row.id || next.archivedAt !== null) throw invalid("newDefaultPropertyId", "Elige otra vivienda activa del hogar");
      await moveDefault(ctx, tx, next.id);
    }
    await tx.updateTable("maintenance_property").set({ archivedAt: ctx.now, isDefault: false, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    await syncReminders(ctx, tx, row.id);
    await archiveDocumentsFor(ctx, propertyRef(row.id), { tx });
    await announce(ctx, tx, "maintenance.property.archived", row);
  });
  return getProperty(ctx, input, t);
}

export async function unarchiveProperty(ctx: HouseholdContext, input: In["unarchive"], t: Translate): Promise<Out["unarchive"]> {
  requirePermission(ctx, "maintenance.property.update");
  await ctx.db.transaction(async (tx) => {
    await holdContacts(tx);
    await lockProperties(tx);
    const row = await lockProperty(tx, input.propertyId);
    if (row.archivedAt === null) return;
    const current = await tx.selectFrom("maintenance_property").select("id").where("isDefault", "=", true).where("archivedAt", "is", null).executeTakeFirst();
    await tx.updateTable("maintenance_property").set({ archivedAt: null, isDefault: !current, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    await syncReminders(ctx, tx, row.id);
    await restoreDocumentsFor(ctx, propertyRef(row.id), { tx });
    await announce(ctx, tx, "maintenance.property.updated", row, { summaryKey: "maintenance.activity.property.unarchived" });
  });
  return getProperty(ctx, input, t);
}

export async function setDefaultProperty(ctx: HouseholdContext, input: In["setDefault"], t: Translate): Promise<Out["setDefault"]> {
  requirePermission(ctx, "maintenance.property.update");
  await ctx.db.transaction(async (tx) => {
    await lockProperties(tx);
    const row = await lockProperty(tx, input.propertyId);
    if (row.archivedAt !== null) throw propertyArchived();
    if (row.isDefault) return;
    await moveDefault(ctx, tx, row.id);
    await announce(ctx, tx, "maintenance.property.updated", row);
  });
  return getProperty(ctx, input, t);
}

/** Solo sin elementos, tareas, intervenciones, incidencias ni contratos (RF-MAN-02 d); sus estancias y documentos se van con ella y sus gastos imputados se conservan en Gastos. */
export async function removeProperty(ctx: HouseholdContext, input: In["remove"], t: Translate): Promise<Out["remove"]> {
  requirePermission(ctx, "maintenance.property.delete");
  await ctx.db.transaction(async (tx) => {
    await lockProperties(tx);
    const row = await lockProperty(tx, input.propertyId);
    if (!(await toProperties(tx, [row], t))[0]?.isEmpty) throw propertyNotEmpty();
    if (row.isDefault) throw defaultPropertyRequired();
    // Los costes, antes que las series de recordatorios que toman los documentos: el orden de borrar un gasto.
    await removeAllocationsFor(ctx, propertyRef(row.id), { tx });
    await removeDocumentsFor(ctx, propertyRef(row.id), { tx });
    await releaseAttachments(ctx, tx, [propertyRef(row.id)]);
    await tx.deleteFrom("maintenance_property").where("id", "=", row.id).execute();
    await announce(ctx, tx, "maintenance.property.deleted", row);
  });
  return { id: input.propertyId, deleted: true };
}
