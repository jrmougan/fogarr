import { ForbiddenError, ValidationError } from "@fogarr/core/kernel";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { DEFAULT_LIST_TYPE } from "@fogarr/module-lists/domain/list-types";
import { mergeOrder } from "@fogarr/module-lists/domain/ordering";
import type { List, ListCreateInput, ListListInput, ListSnapshot, ListSummary, ListUpdateInput, OrderInput } from "@fogarr/module-lists/domain/types";
import { MAX_ACTIVE_LISTS } from "@fogarr/module-lists/domain/types";
import { canAccessList, canDeleteList, canManageMembers, isVisibleToHousehold, listAudience, visibilityChange, type SelectableVisibility } from "@fogarr/module-lists/domain/visibility";
import listsEn from "@fogarr/module-lists/i18n/en.json";
import listsEs from "@fogarr/module-lists/i18n/es.json";
import listsGl from "@fogarr/module-lists/i18n/gl.json";
import type { Page } from "@fogarr/core/contract";
import type { TenantDb } from "@/core/db";
import type { ActivityChanges } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { recordChanges } from "@/core/sync";
import { assertStillMember, emitForList, loadListForRead, loadListForWrite, lockHousehold, lockedMember } from "./access";
import { itemChanges, listChange, sectionChanges } from "./changes";
import { idConflict, invalidInput, isUniqueViolation } from "./errors";
import { forgetList } from "./history.service";
import { validDescription, validIcon, validListName } from "./item-fields";
import { releasePhotos } from "./item-photos";
import { cancelItemReminders, forgetClosedReminders, reminderSource, syncListReminders } from "./item-reminders";
import { countItems, findItems, findSections, findVisibleLists, nextListSortOrder, toListItem, toListSummary, toSection, type ListRow } from "./lists.repo";
import { notifyListShared } from "./notices";
import { skipMissedRuns } from "./recurrence.service";
import { addTemplateItems } from "./templates.service";

// Servicios de listas (docs/spec/03-listas.md, apartado 3.1): funciones públicas
// `(ctx, input) → resultado` que devuelven los tipos de salida del contrato, nunca filas. Toda
// escritura empieza por `requirePermission(ctx, …)` y pasa por `access.ts`, que aplica la
// visibilidad (una privada ajena no existe, sea cual sea el rol) y el archivado. Lo que cambia se
// anota para la sincronización al final de las escrituras (`recordChanges`, RF-NUC-161).

// ---------------------------------------------------------------------------------------
// Validación (RF-LIS-01): el campo que falla va en `data.field`.

const COLOR = /^#[0-9a-fA-F]{6}$/;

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

const notRestricted = () => invalidInput("NOT_RESTRICTED", "Solo se eligen personas en una lista compartida con algunas", { field: "sharedWithMemberIds" });

const invalidMembers = () => invalidInput("INVALID_MEMBERS", "No se puede compartir con ese miembro", { field: "sharedWithMemberIds" });

const sameMembers = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * Con quién se comparte una `RESTRICTED` (RF-LIS-26), sin repetidos y sin quien la creó, que la ve siempre:
 * miembros ACTIVOS de este hogar que puedan ver las listas. Uno que no vale responde lo mismo sea de
 * otro hogar, haya salido o no exista. Quien ya estaba y acaba de salir se quita sin más: quien envía la
 * lista entera puede no saberlo todavía.
 */
async function validMembers(tx: TenantDb, requested: readonly string[], list: { createdByMemberId: string | null; sharedWithMemberIds: readonly string[] }): Promise<string[]> {
  const wanted = [...new Set(requested)].filter((id) => id !== list.createdByMemberId);
  if (wanted.length === 0) return [];
  // Con el hogar bloqueado: si no, quedaría incluido quien está saliendo.
  await lockHousehold(tx);
  const rows = await tx.selectFrom("core_member").select("id").where("id", "in", wanted).where("status", "=", "ACTIVE").where("role", "<>", "GUEST").execute();
  const valid = new Set(rows.map((row) => row.id));
  if (wanted.some((id) => !valid.has(id) && !list.sharedWithMemberIds.includes(id))) {
    throw invalidMembers();
  }
  return wanted.filter((id) => valid.has(id)).sort();
}

/**
 * Crea una lista (RF-LIS-01, RF-LIS-02, RF-LIS-26). Con solo `name` nace `SHOPPING` y del hogar, con
 * `sortOrder` = máximo + 1 del hogar. Privada: su propietario es quien la crea. Con `templateId`, es del tipo de la
 * plantilla y nace con sus elementos (RF-LIS-21 CA2).
 *
 * Con `id`, del cliente o de QUIEN LLAMA desde el servidor (`options.id`: MCP lo deriva de la clave de
 * reintento), repetir la misma alta devuelve la lista ya creada; con otros datos, o si ese `id` es de
 * algo que no se ve, 409 `ID_CONFLICT`.
 */
export async function createList(ctx: HouseholdContext, input: ListCreateInput, options: { id?: string | undefined } = {}): Promise<List> {
  requirePermission(ctx, "lists.list.create");
  if (input.id !== undefined && !isClientId(input.id)) throw invalidInput("INVALID_ID", "El identificador de cliente no es un cuid2", { field: "id" });
  const name = validListName(input.name);
  const description = validDescription(input.description);
  const icon = validIcon(input.icon);
  const color = validColor(input.color);
  const visibility = input.visibility ?? "HOUSEHOLD";
  if (input.sharedWithMemberIds?.length && visibility !== "RESTRICTED") throw notRestricted();
  const requestedId = options.id ?? input.id;
  const id = requestedId ?? createId();

  const isSame = (row: ListRow): boolean =>
    row.createdByMemberId === ctx.member.id &&
    canAccessList(ctx.member.id, row) &&
    row.name === name &&
    // El de una plantilla que quizá ya no está: no se puede comparar.
    (row.type === (input.type ?? DEFAULT_LIST_TYPE) || (input.type === undefined && input.templateId !== undefined)) &&
    row.description === description &&
    row.visibility === visibility &&
    sameMembers(row.sharedWithMemberIds, [...new Set(input.sharedWithMemberIds ?? [])].filter((memberId) => memberId !== ctx.member.id));

  const attempt = () =>
    ctx.db.transaction(async (tx) => {
      if (requestedId !== undefined) {
        const existing = await tx.selectFrom("lists_list").selectAll().where("id", "=", id).executeTakeFirst();
        if (existing) {
          if (!isSame(existing)) throw idConflict();
          return toList(tx, ctx, existing);
        }
      }
      const template = input.templateId === undefined ? undefined : await tx.selectFrom("lists_template").select("type").where("id", "=", input.templateId).executeTakeFirst();
      if (template && input.type !== undefined && input.type !== template.type) throw invalidInput("TEMPLATE_TYPE_MISMATCH", "La plantilla es de otro tipo de lista");
      const type = input.type ?? template?.type ?? DEFAULT_LIST_TYPE;
      const sharedWithMemberIds = await validMembers(tx, input.sharedWithMemberIds ?? [], { createdByMemberId: ctx.member.id, sharedWithMemberIds: [] });
      if (visibility !== "HOUSEHOLD") await assertStillMember(ctx, tx);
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
          sharedWithMemberIds,
          sortOrder: await nextListSortOrder(tx),
          createdByMemberId: ctx.member.id,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      // Si la plantilla no existe, su error deshace también la lista.
      const added = input.templateId === undefined ? { itemIds: [], sectionIds: [] } : await addTemplateItems({ now: ctx.now, memberId: ctx.member.id }, tx, row, input.templateId);
      await recordChanges(tx, ctx, [listChange(row), ...itemChanges(added.itemIds, "UPSERT", row), ...sectionChanges(added.sectionIds, "UPSERT", row)]);
      await emitForList(ctx, tx, row, "lists.list.created", { listId: id, type, visibility }, { summaryParams: { name } });
      await notifyListShared(ctx, tx, row, sharedWithMemberIds);
      return toList(tx, ctx, row);
    });
  try {
    return await attempt();
  } catch (error) {
    if (requestedId === undefined || !isUniqueViolation(error, "lists_list_pkey")) throw error;
    // Dos envíos a la vez de la misma alta, o un `id` que ya existe en otro hogar, que aquí no se ve.
    const visible = await ctx.db.selectFrom("lists_list").select("id").where("id", "=", id).executeTakeFirst();
    if (!visible) throw idConflict();
    return attempt();
  }
}

type ListChanges = Partial<Pick<ListRow, "name" | "description" | "icon" | "color">> & { visibility?: SelectableVisibility; memberIds?: readonly string[] };

/** Quién ve la lista después del cambio pedido, o el error si quien lo pide no puede (RF-LIS-02 CA2, RF-LIS-26 CA2). */
async function nextAudience(ctx: HouseholdContext, tx: TenantDb, row: ListRow, { visibility, memberIds }: ListChanges): Promise<Pick<ListRow, "visibility" | "ownerMemberId" | "sharedWithMemberIds">> {
  const current = { visibility: row.visibility, ownerMemberId: row.ownerMemberId, sharedWithMemberIds: row.sharedWithMemberIds };
  const isMoving = visibility !== undefined && visibility !== row.visibility;
  // Vacía vale: así salen de `RESTRICTED` los clientes que la conocen.
  if (memberIds?.length && (visibility ?? row.visibility) !== "RESTRICTED") throw notRestricted();
  // Una aplicación anterior toma toda lista que no es privada por una del hogar y lo manda al renombrarla: la abriría sin que nadie lo pida.
  if (row.visibility === "RESTRICTED" && visibility === "HOUSEHOLD" && memberIds === undefined) {
    throw new ValidationError("Falta decir que deja de compartirse solo con algunas personas", { field: "sharedWithMemberIds" });
  }
  if (!isMoving && (memberIds === undefined || row.visibility !== "RESTRICTED")) return current;
  // Con el hogar bloqueado: si quien la creó está saliendo o volviendo, se decide con lo que quede. Si ya no consta, no se busca.
  const isCreatorActive = row.visibility !== "RESTRICTED" || (row.createdByMemberId !== null && (await lockedMember(tx, row.createdByMemberId))?.status === "ACTIVE");
  if (isMoving) {
    const change = visibilityChange({ memberId: ctx.member.id, role: ctx.member.role }, row, visibility, isCreatorActive);
    if (change === "forbidden") throw new ForbiddenError("Sin permiso para cambiar la visibilidad de esta lista", { permission: "lists.list.update" });
    if (visibility !== "HOUSEHOLD") await assertStillMember(ctx, tx);
    return { visibility, ownerMemberId: change.ownerMemberId, sharedWithMemberIds: await validMembers(tx, memberIds ?? [], row) };
  }
  if (!canManageMembers(ctx.member.id, row, isCreatorActive)) throw new ForbiddenError("Solo quien creó la lista elige con quién se comparte", { permission: "lists.list.update" });
  const sharedWithMemberIds = await validMembers(tx, memberIds ?? [], row);
  // A falta de quien la creó, que no se quede sin nadie que la vea.
  if (!isCreatorActive && sharedWithMemberIds.length === 0) throw invalidMembers();
  return { ...current, sharedWithMemberIds };
}

/**
 * ÚNICO camino para cambiar una lista ya bloqueada, con quién la ve incluido. Si eso cambia, sus elementos y
 * secciones también se anotan: a quien deja de verla se le retiran y quien empieza a verla los recibe
 * (RF-LIS-17). Sin ningún cambio no escribe nada.
 */
async function changeList(ctx: HouseholdContext, tx: TenantDb, row: ListRow, input: ListChanges): Promise<List> {
  const { name = row.name, description = row.description, icon = row.icon, color = row.color } = input;
  const next = { name, description, icon, color, ...(await nextAudience(ctx, tx, row, input)) };
  const changes: ActivityChanges = {};
  for (const field of ["name", "description", "icon", "color", "visibility"] as const) {
    if (next[field] !== row[field]) changes[field] = { from: row[field], to: next[field] };
  }
  const isSharedChanged = !sameMembers(next.sharedWithMemberIds, row.sharedWithMemberIds);
  if (Object.keys(changes).length === 0 && !isSharedChanged) return toList(tx, ctx, row);

  const updated = await tx
    .updateTable("lists_list")
    .set({ ...next, revision: row.revision + 1, updatedAt: ctx.now })
    .where("id", "=", row.id)
    .returningAll()
    .executeTakeFirstOrThrow();
  const isReshared = isSharedChanged || updated.visibility !== row.visibility;
  if (isReshared) {
    // Lo pendiente de quien deja de verla queda sin asignar (RF-LIS-15 CA2).
    const audience = listAudience(updated);
    if (audience !== null) {
      await tx.updateTable("lists_item").set({ assignedToMemberId: null, updatedAt: ctx.now }).where("listId", "=", row.id).where("isChecked", "=", false).where("assignedToMemberId", "not in", [...audience]).execute();
    }
    await syncListReminders(reminderSource(ctx, tx), updated);
    const seenBefore = listAudience(row);
    if (seenBefore !== null && (audience === null || audience.some((memberId) => !seenBefore.includes(memberId)))) await forgetClosedReminders(reminderSource(ctx, tx), updated);
  }
  const items = isReshared ? await tx.selectFrom("lists_item").select("id").where("listId", "=", row.id).orderBy("id").execute() : [];
  const sections = isReshared ? await findSections(tx, row.id) : [];
  const forgotten = isVisibleToHousehold(row) && !isVisibleToHousehold(updated) ? await forgetList(tx, row) : [];
  await recordChanges(tx, ctx, [
    listChange(updated, "UPSERT", row),
    ...itemChanges(items.map((item) => item.id), "UPSERT", updated, row),
    ...sectionChanges(sections.map((section) => section.id), "UPSERT", updated, row),
    ...forgotten,
  ]);
  const published = row.visibility !== "HOUSEHOLD" && changes.visibility ? { visibility: changes.visibility } : changes;
  const fields = [...Object.keys(changes), ...(isSharedChanged ? ["sharedWithMemberIds"] : [])];
  await emitForList(ctx, tx, updated, "lists.list.updated", { listId: row.id, fields }, { summaryParams: { name: updated.name }, changes: published });
  await notifyListShared(ctx, tx, updated, updated.sharedWithMemberIds.filter((memberId) => !canAccessList(memberId, row)));
  return toList(tx, ctx, updated);
}

/**
 * Edita una lista (RF-LIS-03 CA1, RF-LIS-02 CA2, RF-LIS-26): nombre, descripción, icono, color y
 * visibilidad. El tipo es inmutable (RF-LIS-01 CA4). La actividad anota qué cambió, salvo si
 * la lista deja de verla todo el hogar; al pasarla al hogar, solo ese paso: cómo se llamaba antes no
 * lo ve nadie más (RF-LIS-02 CA1).
 */
export async function updateList(ctx: HouseholdContext, input: ListUpdateInput & { listId: string }): Promise<List> {
  requirePermission(ctx, "lists.list.update");
  return ctx.db.transaction(async (tx) => {
    const row = await loadListForWrite(ctx, tx, input.listId);
    if (input.type !== undefined && input.type !== row.type) throw invalidInput("LIST_TYPE_IMMUTABLE", "El tipo de una lista no se puede cambiar");
    if ((["name", "description", "icon", "color", "visibility", "sharedWithMemberIds"] as const).every((field) => input[field] === undefined)) throw invalidInput("NOTHING_TO_UPDATE", "No hay nada que cambiar");
    return changeList(ctx, tx, row, {
      ...(input.name === undefined ? {} : { name: validListName(input.name) }),
      ...(input.description === undefined ? {} : { description: validDescription(input.description) }),
      ...(input.icon === undefined ? {} : { icon: validIcon(input.icon) }),
      ...(input.color === undefined ? {} : { color: validColor(input.color) }),
      ...(input.visibility === undefined ? {} : { visibility: input.visibility }),
      ...(input.sharedWithMemberIds === undefined ? {} : { memberIds: input.sharedWithMemberIds }),
    });
  });
}

/** Cambia con quién se comparte una lista restringida (RF-LIS-26 CA2): la lista entera de personas. */
export async function setListMembers(ctx: HouseholdContext, input: { listId: string; memberIds: string[] }): Promise<List> {
  requirePermission(ctx, "lists.list.update");
  return ctx.db.transaction(async (tx) => {
    const row = await loadListForWrite(ctx, tx, input.listId);
    if (row.visibility !== "RESTRICTED") throw notRestricted();
    return changeList(ctx, tx, row, { memberIds: input.memberIds });
  });
}

/** Archiva (RF-LIS-03 CA2): sale del índice y queda de solo lectura. Repetirlo no cambia nada. */
export async function archiveList(ctx: HouseholdContext, input: { listId: string }): Promise<List> {
  requirePermission(ctx, "lists.list.update");
  return ctx.db.transaction(async (tx) => {
    const row = await loadListForWrite(ctx, tx, input.listId, { allowArchived: true });
    if (row.archivedAt !== null) return toList(tx, ctx, row);
    const updated = await tx.updateTable("lists_list").set({ archivedAt: ctx.now, revision: row.revision + 1, updatedAt: ctx.now }).where("id", "=", row.id).returningAll().executeTakeFirstOrThrow();
    await syncListReminders(reminderSource(ctx, tx), updated);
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
    if (row.visibility !== "HOUSEHOLD") await assertStillMember(ctx, tx);
    await assertBelowListLimit(tx);
    const updated = await tx.updateTable("lists_list").set({ archivedAt: null, revision: row.revision + 1, updatedAt: ctx.now }).where("id", "=", row.id).returningAll().executeTakeFirstOrThrow();
    await skipMissedRuns(tx, ctx.now, ctx.household.timezone, row.id);
    await syncListReminders(reminderSource(ctx, tx), updated);
    await recordChanges(tx, ctx, [listChange(updated)]);
    await emitForList(ctx, tx, updated, "lists.list.restored", { listId: row.id }, { summaryParams: { name: row.name } });
    return toList(tx, ctx, updated);
  });
}

/**
 * Borra una lista con sus elementos (RF-LIS-03 CA3 y CA4). MEMBER solo las que creó; ADMIN y
 * OWNER, cualquiera que VEAN (una privada ajena sigue siendo 404). Las fotos de sus elementos se
 * sueltan y sus recordatorios se cancelan.
 */
export async function deleteList(ctx: HouseholdContext, input: { listId: string }): Promise<{ deleted: boolean }> {
  requirePermission(ctx, "lists.list.delete");
  return ctx.db.transaction(async (tx) => {
    const row = await loadListForWrite(ctx, tx, input.listId, { allowArchived: true });
    if (!canDeleteList({ memberId: ctx.member.id, role: ctx.member.role }, row)) throw new ForbiddenError("Solo quien creó la lista puede borrarla", { permission: "lists.list.delete" });
    const items = await tx.selectFrom("lists_item").select(["id", "photoAttachmentId"]).where("listId", "=", row.id).orderBy("id").execute();
    const sections = await findSections(tx, row.id);
    await releasePhotos(ctx, tx, items);
    await cancelItemReminders(reminderSource(ctx, tx), items.map((item) => item.id));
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
