import { ForbiddenError, ValidationError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { cleanText } from "@fogarr/core/lib/text";
import { DEFAULT_LIST_TYPE } from "@fogarr/module-lists/domain/list-types";
import { mergeOrder } from "@fogarr/module-lists/domain/ordering";
import type { List, ListCreateInput, ListListInput, ListSnapshot, ListSummary, ListUpdateInput, OrderInput } from "@fogarr/module-lists/domain/types";
import { LIST_DESCRIPTION_MAX, LIST_NAME_MAX, MAX_ACTIVE_LISTS } from "@fogarr/module-lists/domain/types";
import { canDeleteList, isVisibleToHousehold, visibilityChange } from "@fogarr/module-lists/domain/visibility";
import listsEn from "@fogarr/module-lists/i18n/en.json";
import listsEs from "@fogarr/module-lists/i18n/es.json";
import listsGl from "@fogarr/module-lists/i18n/gl.json";
import type { Page } from "@fogarr/core/contract";
import type { TenantDb } from "@/core/db";
import type { ActivityChanges } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { recordChanges } from "@/core/sync";
import { assertStillMember, emitForList, loadListForRead, loadListForWrite } from "./access";
import { itemChanges, listChange, sectionChanges } from "./changes";
import { idConflict, invalidInput } from "./errors";
import { forgetList } from "./history.service";
import { releasePhotos } from "./item-photos";
import { countItems, findItems, findSections, findVisibleLists, nextListSortOrder, toListItem, toListSummary, toSection, type ListRow } from "./lists.repo";

// Servicios de listas (docs/spec/03-listas.md, apartado 3.1): funciones públicas
// `(ctx, input) → resultado` que devuelven los tipos de salida del contrato, nunca filas. Toda
// escritura empieza por `requirePermission(ctx, …)` y pasa por `access.ts`, que aplica la
// visibilidad (una privada ajena no existe, sea cual sea el rol) y el archivado. Lo que cambia se
// anota para la sincronización al final de las escrituras (`recordChanges`, RF-NUC-161).

// ---------------------------------------------------------------------------------------
// Validación (RF-LIS-01): el campo que falla va en `data.field`.

function validName(value: string): string {
  const name = cleanText(value);
  if (name.length === 0 || Array.from(name).length > LIST_NAME_MAX) throw new ValidationError("El nombre debe tener entre 1 y 60 caracteres", { field: "name" });
  return name;
}

function validDescription(value: string | null | undefined): string | null {
  const description = value?.trim() ?? "";
  if (Array.from(description).length > LIST_DESCRIPTION_MAX) throw new ValidationError("La descripción no puede pasar de 200 caracteres", { field: "description" });
  return description.length > 0 ? description : null;
}

const ICON = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;

function validIcon(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (!ICON.test(value)) throw new ValidationError("Icono no válido", { field: "icon" });
  return value;
}

function validColor(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (!COLOR.test(value)) throw new ValidationError("Color no válido", { field: "color" });
  return value.toLowerCase();
}

async function toList(db: TenantDb, ctx: HouseholdContext, row: ListRow): Promise<List> {
  const counts = await countItems(db, [row.id], ctx.member.id);
  return toListSummary(row, counts.get(row.id));
}

/** Listas activas del hogar, también las privadas de otros: el límite es del hogar (apartado 10). */
async function assertBelowListLimit(tx: TenantDb): Promise<void> {
  const row = await tx.selectFrom("lists_list").select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).where("archivedAt", "is", null).executeTakeFirst();
  if (Number(row?.count ?? 0) >= MAX_ACTIVE_LISTS) throw invalidInput("LIST_LIMIT_REACHED", "El hogar ha alcanzado el máximo de listas activas", { max: MAX_ACTIVE_LISTS });
}

// ---------------------------------------------------------------------------------------
// Lecturas

/**
 * Índice (RF-LIS-05): las listas que el miembro VE, con sus recuentos, por `sortOrder` y
 * `createdAt`. Sin `archived=true`, solo las activas. La colección es pequeña (como mucho 200
 * activas): se devuelve entera, con `nextCursor: null`.
 */
export async function listLists(ctx: HouseholdContext, input: ListListInput): Promise<Page<ListSummary>> {
  requirePermission(ctx, "lists.list.read");
  const rows = await findVisibleLists(ctx.db, ctx.member.id, { archived: input.archived === "true", type: input.type });
  const counts = await countItems(ctx.db, rows.map((row) => row.id), ctx.member.id);
  return { items: rows.map((row) => toListSummary(row, counts.get(row.id))), nextCursor: null };
}

/** Instantánea de una lista (`lists.get`): la lista, sus elementos y secciones en su orden y su revisión. */
export async function getListSnapshot(ctx: HouseholdContext, input: { listId: string }): Promise<ListSnapshot> {
  requirePermission(ctx, "lists.list.read");
  const row = await loadListForRead(ctx, input.listId);
  const [list, items, sections] = await Promise.all([toList(ctx.db, ctx, row), findItems(ctx.db, row.id), findSections(ctx.db, row.id)]);
  return { list, items: items.map(toListItem), sections: sections.map(toSection), revision: row.revision };
}

// ---------------------------------------------------------------------------------------
// Escrituras

/**
 * Crea una lista (RF-LIS-01, RF-LIS-02). Con solo `name` nace `SHOPPING` y del hogar, con
 * `sortOrder` = máximo + 1 del hogar. Privada: su propietario es quien la crea.
 *
 * `options.id`: identificador que fija QUIEN LLAMA desde el servidor (MCP lo deriva de la clave de
 * reintento; el contrato de la API no lo admite). Repetir la misma alta devuelve la lista ya
 * creada; con otros datos, 409 `ID_CONFLICT`.
 */
export async function createList(ctx: HouseholdContext, input: ListCreateInput, options: { id?: string | undefined } = {}): Promise<List> {
  requirePermission(ctx, "lists.list.create");
  const name = validName(input.name);
  const description = validDescription(input.description);
  const icon = validIcon(input.icon);
  const color = validColor(input.color);
  const visibility = input.visibility ?? "HOUSEHOLD";
  const type = input.type ?? DEFAULT_LIST_TYPE;
  const id = options.id ?? createId();
  return ctx.db.transaction(async (tx) => {
    if (options.id !== undefined) {
      const existing = await tx.selectFrom("lists_list").selectAll().where("id", "=", id).executeTakeFirst();
      if (existing) {
        const same = existing.createdByMemberId === ctx.member.id && existing.name === name && existing.type === type && existing.description === description && existing.visibility === visibility;
        if (!same) throw idConflict();
        return toList(tx, ctx, existing);
      }
    }
    if (visibility === "PRIVATE") await assertStillMember(ctx, tx);
    await assertBelowListLimit(tx);
    const row = await tx
      .insertInto("lists_list")
      .values({
        id,
        type,
        name,
        description,
        icon,
        color,
        visibility,
        ownerMemberId: visibility === "PRIVATE" ? ctx.member.id : null,
        sortOrder: await nextListSortOrder(tx),
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await recordChanges(tx, ctx, [listChange(row)]);
    await emitForList(ctx, tx, row, "lists.list.created", { listId: id, type, visibility }, { summaryParams: { name } });
    return toList(tx, ctx, row);
  });
}

/**
 * Edita una lista (RF-LIS-03 CA1, RF-LIS-02 CA2): nombre, descripción, icono, color y
 * visibilidad. El tipo es inmutable (RF-LIS-01 CA4). La actividad anota qué cambió, salvo si
 * la lista queda privada; al pasarla al hogar, solo ese paso: cómo se llamaba siendo privada no
 * lo ve nadie más (RF-LIS-02 CA1).
 */
export async function updateList(ctx: HouseholdContext, input: ListUpdateInput & { listId: string }): Promise<List> {
  requirePermission(ctx, "lists.list.update");
  const recognized = (["name", "description", "icon", "color", "visibility"] as const).filter((field) => input[field] !== undefined);
  return ctx.db.transaction(async (tx) => {
    const row = await loadListForWrite(ctx, tx, input.listId);
    if (input.type !== undefined && input.type !== row.type) throw invalidInput("LIST_TYPE_IMMUTABLE", "El tipo de una lista no se puede cambiar");
    if (recognized.length === 0) throw invalidInput("NOTHING_TO_UPDATE", "No hay nada que cambiar");

    const next = {
      name: input.name === undefined ? row.name : validName(input.name),
      description: input.description === undefined ? row.description : validDescription(input.description),
      icon: input.icon === undefined ? row.icon : validIcon(input.icon),
      color: input.color === undefined ? row.color : validColor(input.color),
      visibility: row.visibility,
      ownerMemberId: row.ownerMemberId,
    };
    if (input.visibility !== undefined && input.visibility !== row.visibility) {
      const change = visibilityChange({ memberId: ctx.member.id, role: ctx.member.role }, row, input.visibility);
      if (change === "forbidden") throw new ForbiddenError("Sin permiso para cambiar la visibilidad de esta lista", { permission: "lists.list.update" });
      if (input.visibility === "PRIVATE") await assertStillMember(ctx, tx);
      next.visibility = input.visibility;
      next.ownerMemberId = change.ownerMemberId;
    }

    const changes: ActivityChanges = {};
    for (const field of ["name", "description", "icon", "color", "visibility"] as const) {
      if (next[field] !== row[field]) changes[field] = { from: row[field], to: next[field] };
    }
    if (Object.keys(changes).length === 0) return toList(tx, ctx, row);

    const updated = await tx
      .updateTable("lists_list")
      .set({ ...next, revision: row.revision + 1, updatedAt: ctx.now })
      .where("id", "=", row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    // Si cambia quién la ve, sus elementos y secciones también: a quien deja de verla se le retiran y
    // quien empieza a verla los recibe (RF-LIS-17).
    const reshared = updated.visibility !== row.visibility;
    const items = reshared ? await tx.selectFrom("lists_item").select("id").where("listId", "=", row.id).orderBy("id").execute() : [];
    const sections = reshared ? await findSections(tx, row.id) : [];
    const forgotten = isVisibleToHousehold(row) && !isVisibleToHousehold(updated) ? await forgetList(tx, row) : [];
    await recordChanges(tx, ctx, [
      listChange(updated, "UPSERT", row),
      ...itemChanges(items.map((item) => item.id), "UPSERT", updated, row),
      ...sectionChanges(sections.map((section) => section.id), "UPSERT", updated, row),
      ...forgotten,
    ]);
    const published = row.visibility !== "HOUSEHOLD" && changes.visibility ? { visibility: changes.visibility } : changes;
    await emitForList(ctx, tx, updated, "lists.list.updated", { listId: row.id, fields: Object.keys(changes) }, { summaryParams: { name: updated.name }, changes: published });
    return toList(tx, ctx, updated);
  });
}

/** Cambia con quién se comparte una lista restringida (RF-LIS-26 CA2). */
export async function setListMembers(_ctx: HouseholdContext, _input: { listId: string; memberIds: string[] }): Promise<List> {
  throw new Error("Sin implementar");
}

/** Archiva (RF-LIS-03 CA2): sale del índice y queda de solo lectura. Repetirlo no cambia nada. */
export async function archiveList(ctx: HouseholdContext, input: { listId: string }): Promise<List> {
  requirePermission(ctx, "lists.list.update");
  return ctx.db.transaction(async (tx) => {
    const row = await loadListForWrite(ctx, tx, input.listId, { allowArchived: true });
    if (row.archivedAt !== null) return toList(tx, ctx, row);
    const updated = await tx.updateTable("lists_list").set({ archivedAt: ctx.now, revision: row.revision + 1, updatedAt: ctx.now }).where("id", "=", row.id).returningAll().executeTakeFirstOrThrow();
    await recordChanges(tx, ctx, [listChange(updated)]);
    await emitForList(ctx, tx, updated, "lists.list.archived", { listId: row.id }, { summaryParams: { name: row.name } });
    return toList(tx, ctx, updated);
  });
}

/** Restaura una lista archivada (RF-LIS-03 CA2). Repetirlo no cambia nada. */
export async function restoreList(ctx: HouseholdContext, input: { listId: string }): Promise<List> {
  requirePermission(ctx, "lists.list.update");
  return ctx.db.transaction(async (tx) => {
    const row = await loadListForWrite(ctx, tx, input.listId, { allowArchived: true });
    if (row.archivedAt === null) return toList(tx, ctx, row);
    if (row.visibility === "PRIVATE") await assertStillMember(ctx, tx);
    await assertBelowListLimit(tx);
    const updated = await tx.updateTable("lists_list").set({ archivedAt: null, revision: row.revision + 1, updatedAt: ctx.now }).where("id", "=", row.id).returningAll().executeTakeFirstOrThrow();
    await recordChanges(tx, ctx, [listChange(updated)]);
    await emitForList(ctx, tx, updated, "lists.list.restored", { listId: row.id }, { summaryParams: { name: row.name } });
    return toList(tx, ctx, updated);
  });
}

/**
 * Borra una lista con sus elementos (RF-LIS-03 CA3 y CA4). MEMBER solo las que creó; ADMIN y
 * OWNER, cualquiera que VEAN (una privada ajena sigue siendo 404). Las fotos de sus elementos se
 * sueltan. No hay recordatorios que cancelar todavía (RF-LIS-23, v1).
 */
export async function deleteList(ctx: HouseholdContext, input: { listId: string }): Promise<{ deleted: boolean }> {
  requirePermission(ctx, "lists.list.delete");
  return ctx.db.transaction(async (tx) => {
    const row = await loadListForWrite(ctx, tx, input.listId, { allowArchived: true });
    if (!canDeleteList({ memberId: ctx.member.id, role: ctx.member.role }, row)) throw new ForbiddenError("Solo quien creó la lista puede borrarla", { permission: "lists.list.delete" });
    const items = await tx.selectFrom("lists_item").select(["id", "photoAttachmentId"]).where("listId", "=", row.id).orderBy("id").execute();
    const sections = await findSections(tx, row.id);
    await releasePhotos(ctx, tx, items);
    // Los elementos y las secciones caen en cascada con la lista.
    await tx.deleteFrom("lists_list").where("id", "=", row.id).execute();
    await recordChanges(tx, ctx, [listChange(row, "DELETE"), ...itemChanges(items.map((item) => item.id), "DELETE", row), ...sectionChanges(sections.map((section) => section.id), "DELETE", row)]);
    await emitForList(ctx, tx, row, "lists.list.deleted", { listId: row.id, name: row.name, itemCount: items.length }, { summaryParams: { name: row.name } });
    return { deleted: true };
  });
}

/**
 * Reordena las listas activas que el miembro ve (RF-LIS-04): reescribe `sortOrder` 1..n en una
 * transacción; las visibles no incluidas van al final en su orden y los identificadores
 * desconocidos, archivados o no visibles se ignoran (CA2).
 */
export async function reorderLists(ctx: HouseholdContext, input: OrderInput): Promise<{ reordered: number }> {
  requirePermission(ctx, "lists.list.update");
  return ctx.db.transaction(async (tx) => {
    // Las activas, bloqueadas SIEMPRE en el mismo orden: dos reordenaciones simultáneas van una
    // detrás de otra en vez de bloquearse entre sí, y nadie cambia la visibilidad entretanto.
    const locked = new Set((await tx.selectFrom("lists_list").select("id").where("archivedAt", "is", null).orderBy("id").forUpdate().execute()).map((row) => row.id));
    // Una lista creada o restaurada después de bloquear se queda donde estaba: escribirla sería
    // bloquearla fuera de orden, y otra reordenación simultánea acabaría en interbloqueo.
    const rows = (await findVisibleLists(tx, ctx.member.id, { archived: false })).filter((row) => locked.has(row.id));
    const order = mergeOrder(rows.map((row) => row.id), input.order);
    const current = new Map(rows.map((row) => [row.id, row.sortOrder]));
    const moved: ListRow[] = [];
    let index = 0;
    for (const id of order) {
      index += 1;
      if (current.get(id) === index) continue;
      const row = await tx.updateTable("lists_list").set({ sortOrder: index }).where("id", "=", id).returningAll().executeTakeFirst();
      if (row) moved.push(row);
    }
    await recordChanges(tx, ctx, moved.map((row) => listChange(row)));
    return { reordered: order.length };
  });
}

// ---------------------------------------------------------------------------------------
// Ciclo de vida (RF-LIS-06)

const DEFAULT_NAMES: Record<string, unknown> = { es: listsEs, gl: listsGl, en: listsEn };

/** Nombre de la lista predeterminada en el idioma del hogar (`lists.defaults.shoppingListName`), con `es` de reserva. */
export function defaultShoppingListName(locale: string): string {
  const read = (messages: unknown): string | undefined => {
    const lists = (messages as { lists?: { defaults?: { shoppingListName?: unknown } } } | undefined)?.lists;
    const name = lists?.defaults?.shoppingListName;
    return typeof name === "string" && name.trim() ? name : undefined;
  };
  return read(DEFAULT_NAMES[locale]) ?? read(listsEs) ?? "Compra";
}

/**
 * Al activar el módulo en un hogar SIN listas, y al crear un hogar que nace con él, crea una lista de la compra del hogar con el
 * nombre traducido al idioma del hogar (RF-LIS-06). Idempotente: si el hogar tiene alguna
 * lista (también archivada o privada), no hace nada, así que desactivar y reactivar no crea
 * otra (CA1). Lo ejecuta el núcleo, con el contexto de quien activa el módulo o crea el hogar y
 * dentro de su transacción (CA3).
 */
export async function createDefaultList(ctx: HouseholdContext): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const any = await tx.selectFrom("lists_list").select("id").limit(1).executeTakeFirst();
    if (any) return;
    const name = defaultShoppingListName(ctx.household.locale);
    const id = createId();
    const row = await tx
      .insertInto("lists_list")
      .values({ id, type: "SHOPPING", name, visibility: "HOUSEHOLD", sortOrder: 1, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
      .returningAll()
      .executeTakeFirstOrThrow();
    await recordChanges(tx, ctx, [listChange(row)]);
    await emitForList(ctx, tx, row, "lists.list.created", { listId: id, type: "SHOPPING", visibility: "HOUSEHOLD" }, { summaryParams: { name } });
  });
}
