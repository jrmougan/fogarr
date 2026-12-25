import { isDomainError, isReminderDate, ValidationError } from "@fogarr/core/kernel";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { isCustomAisle, normalizeAisle } from "@fogarr/module-lists/domain/aisles";
import { LIST_TYPE_CAPABILITIES, type ListTypeCapabilities } from "@fogarr/module-lists/domain/list-types";
import { mergeOrder } from "@fogarr/module-lists/domain/ordering";
import { ITEM_PRICE_MAX_CENTS, MAX_ITEMS_PER_LIST } from "@fogarr/module-lists/domain/types";
import type { ItemCheckResult, ItemCreateInput, ItemResult, ItemUpdateInput, ListItem, OrderInput } from "@fogarr/module-lists/domain/types";
import { canAssignTo, listAudience } from "@fogarr/module-lists/domain/visibility";
import { normalizeItemUrl } from "@fogarr/module-lists/domain/wish";
import type { TenantDb } from "@/core/db";
import { emit, emitFrom } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { recordChanges } from "@/core/sync";
import { emitForList, loadListForWrite, lockedMember, lockHousehold } from "./access";
import { aisleRules, type AisleRules } from "./aisles.service";
import { itemChanges, listChange } from "./changes";
import { idConflict, invalidInput, isUniqueViolation, itemNotFound } from "./errors";
import { fieldNotAllowed, validAisle, validItemName, validNote, validQuantity, validUnit } from "./item-fields";
import { recordUsage, type ItemUsage } from "./history.service";
import { releasePhotos, replacePhoto } from "./item-photos";
import { cancelItemReminders, reminderSource, syncItemReminders, type TxSource } from "./item-reminders";
import { bumpRevision, findItem, findItems, nextItemSortOrder, toListItem, type ItemRow, type ListRow } from "./lists.repo";
import { notifyItemsAssigned } from "./notices";

// Servicios de elementos (docs/spec/03-listas.md, apartado 3.2). Toda escritura:
//  1. empieza por `requirePermission`;
//  2. bloquea la lista (`loadListForWrite`): visibilidad, archivado y orden de llegada;
//  3. incrementa `lists_list.revision` en la misma transacción y la devuelve (apartado 5.2,
//     regla 1) — solo si algo cambió;
//  4. pone al día los recordatorios de las tareas con fecha (`item-reminders.ts`, RF-LIS-23);
//  5. anota la lista y cada elemento cambiado para la sincronización, al final de sus escrituras
//     y una sola vez (`recordChanges`, RF-NUC-161);
//  6. emite su evento, sin auditar: una compra son decenas de marcados (apartado 9.1).
// Los procedimientos `offline: true` son operaciones de intención y no rechazan por datos
// obsoletos: no hay «revisión esperada».

type Capabilities = ListTypeCapabilities;

const capabilitiesOf = (list: ListRow): Capabilities => LIST_TYPE_CAPABILITIES[list.type];

/** Enlace de un deseo (RF-LIS-25). */
function validUrl(caps: Capabilities, value: string | null): string | null {
  const requested = normalizeItemUrl(value);
  if (!caps.wish && (requested.kind === "invalid" || requested.url !== null)) throw fieldNotAllowed("url");
  if (requested.kind === "invalid") throw new ValidationError("El enlace debe empezar por http:// o https:// y no pasar de 2000 caracteres", { field: "url" });
  return requested.url;
}

/** Precio estimado de un deseo (RF-LIS-25): céntimos enteros, cero incluido. */
function validPrice(caps: Capabilities, value: number | null): number | null {
  if (value === null) return null;
  if (!caps.wish) throw fieldNotAllowed("estimatedPriceCents");
  if (!Number.isInteger(value) || value < 0 || value > ITEM_PRICE_MAX_CENTS) throw new ValidationError("El precio estimado no es válido", { field: "estimatedPriceCents" });
  return value;
}

/** Fecha de una tarea (RF-LIS-23), dentro de lo que admite un recordatorio: una pasada vale. */
function validDueDate(caps: Capabilities, value: string | null): string | null {
  if (value === null) return null;
  if (!caps.dueDate) throw fieldNotAllowed("dueDate");
  if (!isReminderDate(value)) throw new ValidationError("Fecha fuera de rango", { field: "dueDate" });
  return value;
}

/**
 * Sección de ESTA lista (RF-LIS-24). Una que ya no está (la han borrado con la petición a medias) deja
 * el elemento sin sección en vez de rechazarlo: estas escrituras se encolan sin conexión.
 */
async function validSection(tx: TenantDb, list: ListRow, value: string | null): Promise<string | null> {
  if (value === null) return null;
  if (!capabilitiesOf(list).sections) throw fieldNotAllowed("sectionId");
  if (!isClientId(value)) throw invalidInput("INVALID_SECTION", "Esa sección no es de esta lista", { field: "sectionId" });
  const section = await tx.selectFrom("lists_section").select("id").where("id", "=", value).where("listId", "=", list.id).executeTakeFirst();
  return section?.id ?? null;
}

/**
 * Se asigna a un miembro ACTIVO de este hogar (RF-LIS-15 CA1), con o sin cuenta y que pueda
 * ver las listas (no un invitado); en una lista privada, solo a su propietario (CA2). Uno de
 * otro hogar no existe para el cliente acotado: el mismo 422.
 */
async function validAssignee(tx: TenantDb, list: ListRow, memberId: string | null): Promise<string | null> {
  if (memberId === null) return null;
  // Con el hogar bloqueado: si no, el elemento podría quedarse asignado a quien sale (CA5).
  const member = await lockedMember(tx, memberId);
  if (!member || member.status !== "ACTIVE" || member.role === "GUEST" || !canAssignTo(list, memberId)) {
    throw invalidInput("ASSIGNEE_NOT_ALLOWED", "No se puede asignar a ese miembro", { field: "assignedToMemberId" });
  }
  return member.id;
}

// ---------------------------------------------------------------------------------------
// Alta (RF-LIS-07)

interface NewItem {
  name: string;
  quantity: string | null;
  unit: string | null;
  note: string | null;
  aisleKey: string | null;
  assignedToMemberId: string | null;
  url: string | null;
  estimatedPriceCents: number | null;
  dueDate: string | null;
}

/**
 * ¿Es la misma alta que ya se guardó con ese `id`? (Apartado 5.2, regla 3: un reenvío.) Solo
 * cuenta lo que la petición dice de forma explícita: el pasillo autoasignado no. Tampoco la sección,
 * que cambia sola si alguien la borra.
 */
function sameCreation(row: ItemRow, input: ItemCreateInput, wanted: NewItem): boolean {
  const existing = toListItem(row);
  if (existing.name !== wanted.name || existing.quantity !== wanted.quantity || existing.unit !== wanted.unit || existing.note !== wanted.note || existing.url !== wanted.url || existing.estimatedPriceCents !== wanted.estimatedPriceCents) return false;
  if (input.aisleKey !== undefined && existing.aisleKey !== wanted.aisleKey) return false;
  if (input.assignedToMemberId !== undefined && existing.assignedToMemberId !== wanted.assignedToMemberId) return false;
  if (input.dueDate !== undefined && existing.dueDate !== wanted.dueDate) return false;
  return true;
}

/** Un alta con lo que se valida antes de abrir la transacción. */
interface PreparedItem {
  input: ItemCreateInput;
  id: string;
  name: string;
}

/** Asignar al crear es editar: exige además `lists.item.update`. */
function prepareItem(ctx: HouseholdContext, input: ItemCreateInput): PreparedItem {
  if (input.assignedToMemberId !== undefined && input.assignedToMemberId !== null) requirePermission(ctx, "lists.item.update");
  if (input.id !== undefined && !isClientId(input.id)) throw invalidInput("INVALID_ID", "El identificador de cliente no es un cuid2", { field: "id" });
  return { input, id: input.id ?? createId(), name: validItemName(input.name) };
}

/** `created`: se ha guardado ahora; `false`, era el reenvío de un alta que ya estaba. */
type InsertedItem = ItemResult & { created: boolean; usage: ItemUsage };

/** Guarda un alta en la lista ya bloqueada, en la transacción de quien llama, que la termina con `finishInsert`. */
async function insertItem(ctx: HouseholdContext, tx: TenantDb, list: ListRow, rules: AisleRules, { input, id, name }: PreparedItem): Promise<InsertedItem> {
  const caps = capabilitiesOf(list);
  const wanted: NewItem = {
    name,
    quantity: input.quantity === undefined ? null : validQuantity(caps, input.quantity),
    unit: input.unit === undefined ? null : validUnit(caps, input.unit),
    note: input.note === undefined ? null : validNote(input.note),
    aisleKey: validAisle(caps, rules, input.aisleKey, name),
    assignedToMemberId: input.assignedToMemberId === undefined ? null : await validAssignee(tx, list, input.assignedToMemberId),
    url: input.url === undefined ? null : validUrl(caps, input.url),
    estimatedPriceCents: input.estimatedPriceCents === undefined ? null : validPrice(caps, input.estimatedPriceCents),
    dueDate: input.dueDate === undefined ? null : validDueDate(caps, input.dueDate),
  };
  // Elegir el pasillo que ya tocaba no es corregirlo (RF-LIS-20 CA3).
  const chosen = caps.aisles && input.aisleKey !== undefined && wanted.aisleKey !== rules.auto(name);
  const usage: ItemUsage = { name, quantity: wanted.quantity, unit: wanted.unit, ...(chosen ? { aisle: { key: wanted.aisleKey } } : {}) };
  if (input.id !== undefined) {
    const existing = await tx.selectFrom("lists_item").selectAll().where("id", "=", id).executeTakeFirst();
    if (existing) {
      if (existing.listId !== list.id || !sameCreation(existing, input, wanted)) throw idConflict();
      return { item: toListItem(existing), revision: list.revision, created: false, usage };
    }
  }
  const count = await tx.selectFrom("lists_item").select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).where("listId", "=", list.id).executeTakeFirst();
  if (Number(count?.count ?? 0) >= MAX_ITEMS_PER_LIST) throw invalidInput("ITEM_LIMIT_REACHED", "La lista ha alcanzado el máximo de elementos", { max: MAX_ITEMS_PER_LIST });
  const row = await tx
    .insertInto("lists_item")
    .values({ id, listId: list.id, ...wanted, sectionId: await validSection(tx, list, input.sectionId ?? null), sortOrder: await nextItemSortOrder(tx, list.id), createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
    .returningAll()
    .executeTakeFirstOrThrow();
  const revision = await bumpRevision(tx, list.id);
  return { item: toListItem(row), revision, created: true, usage };
}

/**
 * Termina un alta de uno o varios elementos, después de guardarlos todos: pone sus recordatorios, anota los que se han
 * creado para la sincronización, en UNA llamada (RF-NUC-161), emite sus eventos y avisa a los asignados. Un reenvío no ha
 * escrito nada: ni se anota ni se emite.
 */
async function finishInsert(ctx: HouseholdContext, tx: TenantDb, list: ListRow, results: readonly InsertedItem[]): Promise<void> {
  const created = results.filter((result) => result.created).map((result) => result.item);
  if (created.length === 0) return;
  await syncItemReminders(reminderSource(ctx, tx), list, created.filter((item) => item.dueDate !== null).map((item) => item.id));
  await recordChanges(tx, ctx, [listChange(list), ...itemChanges(created.map((item) => item.id), "UPSERT", list)]);
  for (const { id: itemId, assignedToMemberId } of created) {
    await emit(ctx, "lists.item.created", { listId: list.id, itemId }, { tx });
    if (assignedToMemberId !== null) await emit(ctx, "lists.item.assigned", { listId: list.id, itemId, assignedToMemberId }, { tx });
  }
  await notifyItemsAssigned(ctx, tx, list, created.map((item) => item.assignedToMemberId));
}

/** Los artículos de un alta ya confirmada, para recordarlos (RF-LIS-20). Un reenvío no cuenta otra vez. */
const usagesOf = (results: readonly InsertedItem[]): ItemUsage[] => results.filter((result) => result.created).map((result) => result.usage);

/**
 * Ejecuta la transacción de un alta. Dos envíos simultáneos de la misma alta, o un `id` que ya
 * existe en otro hogar (el cliente acotado no lo ve), chocan con la clave primaria. Si es la
 * misma alta de esta lista, el reintento la encuentra y la devuelve; si no, 409. `inserting`
 * dice qué alta se estaba guardando al fallar.
 */
async function retryOnSameId<T>(ctx: HouseholdContext, attempt: () => Promise<T>, inserting: () => PreparedItem | undefined): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    const item = inserting();
    if (!isUniqueViolation(error, "lists_item_pkey") || item?.input.id === undefined) throw error;
    const visible = await ctx.db.selectFrom("lists_item").select("id").where("id", "=", item.id).executeTakeFirst();
    if (!visible) throw idConflict();
    return attempt();
  }
}

/**
 * Añade un elemento (RF-LIS-07, RF-LIS-08, RF-LIS-14, RF-LIS-15). Solo `name` es obligatorio;
 * `sortOrder` = máximo + 1 de la lista. Admite un `id` de cliente (CA5): reenviar la misma alta
 * devuelve el elemento ya creado; un `id` usado por otra cosa (también en otro hogar), 409
 * `ID_CONFLICT`. Asignar al crear es editar: exige además `lists.item.update`.
 */
export async function createItem(ctx: HouseholdContext, input: ItemCreateInput & { listId: string }): Promise<ItemResult> {
  requirePermission(ctx, "lists.item.create");
  const item = prepareItem(ctx, input);
  const attempt = () =>
    ctx.db.transaction(async (tx) => {
      const list = await loadListForWrite(ctx, tx, input.listId);
      const result = await insertItem(ctx, tx, list, await aisleRules(tx, list, [item.name]), item);
      await finishInsert(ctx, tx, list, [result]);
      return result;
    });
  const result = await retryOnSameId(ctx, attempt, () => item);
  await recordUsage(ctx, input.listId, usagesOf([result]));
  return { item: result.item, revision: result.revision };
}

/**
 * Añade UN elemento a una lista ya BLOQUEADA (`loadListForWrite`) dentro de una transacción que
 * abrió quien llama, con las reglas de `createItem` (permiso, límite, pasillo, al final, autor,
 * revisión, `recordChanges` y evento). Es el alta de las propuestas de otros módulos
 * (RF-LIS-36 CA3, `list-target.ts`): sin `id` de cliente, así que no hay reenvíos que reintentar. No
 * alimenta los artículos frecuentes, que se anotan después de confirmar y aquí confirma otro.
 */
export async function createItemInTransaction(ctx: HouseholdContext, tx: TenantDb, list: ListRow, input: Omit<ItemCreateInput, "id">): Promise<ItemResult> {
  requirePermission(ctx, "lists.item.create");
  const item = prepareItem(ctx, input);
  const result = await insertItem(ctx, tx, list, await aisleRules(tx, list, [item.name]), item);
  await finishInsert(ctx, tx, list, [result]);
  return { item: result.item, revision: result.revision };
}

/** Como mucho tantos elementos en un alta en bloque (apartado 5.3). */
export const MAX_ITEMS_PER_BATCH = 50;

/** El mismo error de dominio, con el elemento que lo causa en `data.index` (desde 0). */
function withIndex(error: unknown, index: number): unknown {
  return isDomainError(error) ? Object.assign(error, { data: { ...error.data, index } }) : error;
}

/**
 * Añade de 1 a 50 elementos en UNA transacción (apartado 5.3, `lists_add_items`): entran todos,
 * en el orden pedido, o ninguno. Cada uno sigue las reglas de `createItem`; si uno falla, el
 * error es el suyo con `data.index`.
 */
export async function createItems(ctx: HouseholdContext, input: { listId: string; items: readonly ItemCreateInput[] }): Promise<{ items: ListItem[]; revision: number }> {
  requirePermission(ctx, "lists.item.create");
  if (input.items.length === 0 || input.items.length > MAX_ITEMS_PER_BATCH) throw new ValidationError("Se añaden de 1 a 50 elementos a la vez", { field: "items", max: MAX_ITEMS_PER_BATCH });
  // Elemento en curso; `null` mientras lo que se hace (cargar la lista, confirmar) es de todos.
  let current: number | null = null;
  const prepared: PreparedItem[] = [];
  const attempt = () =>
    ctx.db.transaction(async (tx) => {
      current = null;
      const list = await loadListForWrite(ctx, tx, input.listId);
      const rules = await aisleRules(tx, list, prepared.map((item) => item.name));
      const results: InsertedItem[] = [];
      let { revision } = list;
      for (const [index, item] of prepared.entries()) {
        current = index;
        const result = await insertItem(ctx, tx, list, rules, item);
        results.push(result);
        // Un reenvío devuelve la revisión con la que se cargó la lista: nunca retrocede.
        revision = Math.max(revision, result.revision);
      }
      current = null;
      await finishInsert(ctx, tx, list, results);
      return { results, revision };
    });
  try {
    for (const [index, item] of input.items.entries()) {
      current = index;
      prepared.push(prepareItem(ctx, item));
    }
    const { results, revision } = await retryOnSameId(ctx, attempt, () => (current === null ? undefined : prepared[current]));
    await recordUsage(ctx, input.listId, usagesOf(results));
    return { items: results.map((result) => result.item), revision };
  } catch (error) {
    throw current === null ? error : withIndex(error, current);
  }
}

// ---------------------------------------------------------------------------------------
// Edición, borrado y marcado

const EDITABLE = ["name", "quantity", "unit", "note", "aisleKey", "assignedToMemberId", "sectionId", "url", "estimatedPriceCents", "photoAttachmentId", "dueDate"] as const;

/**
 * Edita un elemento campo a campo (RF-LIS-09 CA1): solo cambia lo que viene; `null` borra el
 * campo. Gana la última escritura que llega, campo a campo. Cambiar el nombre no recalcula el
 * pasillo, salvo que no tuviera (RF-LIS-14 CA4). Un elemento ya borrado: 404 `ITEM_NOT_FOUND`
 * (CA3).
 */
export async function updateItem(ctx: HouseholdContext, input: ItemUpdateInput & { listId: string; itemId: string }): Promise<ItemResult> {
  requirePermission(ctx, "lists.item.update");
  if (EDITABLE.every((field) => input[field] === undefined)) throw invalidInput("NOTHING_TO_UPDATE", "No hay nada que cambiar");
  // Pasillo que ha elegido la persona, para recordarlo después de confirmar (RF-LIS-20 CA3).
  let learned: ItemUsage | null = null;
  const result = await ctx.db.transaction(async (tx) => {
    learned = null;
    const list = await loadListForWrite(ctx, tx, input.listId);
    const row = await findItem(tx, list.id, input.itemId);
    if (!row) throw itemNotFound();
    const caps = capabilitiesOf(list);
    const name = input.name === undefined ? row.name : validItemName(input.name);
    const rules = await aisleRules(tx, list, [name]);
    let aisleKey = row.aisleKey;
    let picked = false;
    // El que ya tiene vale aunque el hogar lo haya borrado: reenviarlo no es elegirlo.
    if (input.aisleKey !== undefined && input.aisleKey !== row.aisleKey) {
      const requested = normalizeAisle(input.aisleKey, (key) => rules.isKnown(key) || isCustomAisle(key));
      if (requested.kind === "invalid") throw caps.aisles ? invalidInput("INVALID_AISLE", "Ese pasillo no existe") : fieldNotAllowed("aisleKey");
      if (requested.kind === "set") {
        if (!caps.aisles && requested.key !== null) throw fieldNotAllowed("aisleKey");
        // Uno que alguien acaba de borrar deja el elemento sin pasillo, pero no se recuerda como elección.
        picked = requested.key === null || rules.isKnown(requested.key);
        aisleKey = picked ? requested.key : null;
      }
    } else if (input.aisleKey === undefined && caps.aisles && row.aisleKey === null && name !== row.name) {
      aisleKey = rules.auto(name);
    }
    const next = {
      name,
      quantity: input.quantity === undefined ? toListItem(row).quantity : validQuantity(caps, input.quantity),
      unit: input.unit === undefined ? row.unit : validUnit(caps, input.unit),
      note: input.note === undefined ? row.note : validNote(input.note),
      aisleKey,
      assignedToMemberId: input.assignedToMemberId === undefined || input.assignedToMemberId === row.assignedToMemberId ? row.assignedToMemberId : await validAssignee(tx, list, input.assignedToMemberId),
      sectionId: input.sectionId === undefined ? row.sectionId : await validSection(tx, list, input.sectionId),
      url: input.url === undefined ? row.url : validUrl(caps, input.url),
      estimatedPriceCents: input.estimatedPriceCents === undefined ? row.estimatedPriceCents : validPrice(caps, input.estimatedPriceCents),
      photoAttachmentId: input.photoAttachmentId === undefined ? row.photoAttachmentId : input.photoAttachmentId,
      dueDate: input.dueDate === undefined ? row.dueDate : validDueDate(caps, input.dueDate),
    };
    const current = toListItem(row);
    const changed = EDITABLE.some((field) => next[field] !== current[field]);
    if (!changed) return { item: current, revision: list.revision };
    if (next.photoAttachmentId !== row.photoAttachmentId) await replacePhoto(ctx, tx, row, next.photoAttachmentId);
    if (picked && next.aisleKey !== row.aisleKey) learned = { name, quantity: null, unit: null, aisle: { key: next.aisleKey } };

    const updated = await tx.updateTable("lists_item").set({ ...next, updatedAt: ctx.now }).where("id", "=", row.id).where("listId", "=", list.id).returningAll().executeTakeFirstOrThrow();
    const revision = await bumpRevision(tx, list.id);
    // Con otra fecha es otra vez: también si es la que tuvo antes de quitársela.
    await syncItemReminders(reminderSource(ctx, tx), list, [row.id], { isUndone: next.dueDate !== row.dueDate });
    await recordChanges(tx, ctx, [listChange(list), ...itemChanges([row.id], "UPSERT", list)]);
    if (next.assignedToMemberId !== row.assignedToMemberId) {
      await emit(ctx, "lists.item.assigned", { listId: list.id, itemId: row.id, assignedToMemberId: next.assignedToMemberId }, { tx });
      // De lo que ya está hecho no hay nada que encargar.
      if (!row.isChecked) await notifyItemsAssigned(ctx, tx, list, [next.assignedToMemberId]);
    }
    return { item: toListItem(updated), revision };
  });
  if (learned) await recordUsage(ctx, input.listId, [learned], { counts: false });
  return result;
}

/** Borra un elemento (RF-LIS-09). Ya borrado (por otro, o por «vaciar marcados»): 404 `ITEM_NOT_FOUND`. */
export async function deleteItem(ctx: HouseholdContext, input: { listId: string; itemId: string }): Promise<{ deleted: boolean; revision: number }> {
  requirePermission(ctx, "lists.item.delete");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const deleted = await tx.deleteFrom("lists_item").where("id", "=", input.itemId).where("listId", "=", list.id).returning(["id", "photoAttachmentId"]).executeTakeFirst();
    if (!deleted) throw itemNotFound();
    await releasePhotos(ctx, tx, [deleted]);
    await cancelItemReminders(reminderSource(ctx, tx), [deleted.id]);
    const revision = await bumpRevision(tx, list.id);
    await recordChanges(tx, ctx, [listChange(list), ...itemChanges([input.itemId], "DELETE", list)]);
    await emit(ctx, "lists.item.deleted", { listId: list.id, itemId: input.itemId }, { tx });
    return { deleted: true, revision };
  });
}

/**
 * Marca o desmarca (RF-LIS-10): operación de INTENCIÓN, sin lectura previa: un `UPDATE`
 * condicionado a que el elemento esté en el estado contrario. Repetirla devuelve
 * `changed: false` y no toca autor ni fecha (CA1); de dos marcados simultáneos, el primero que
 * llega es el autor (CA3, la lista bloqueada los pone en fila); marcar y desmarcar a la vez:
 * gana el último que llega (CA4).
 */
export async function setItemChecked(ctx: HouseholdContext, input: { listId: string; itemId: string }, checked: boolean): Promise<ItemCheckResult> {
  requirePermission(ctx, "lists.item.check");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const revision = await changeChecked(reminderSource(ctx, tx), list, input.itemId, checked, ctx.member.id);
    if (revision !== null) return { changed: true, isChecked: checked, revision };
    if (!(await findItem(tx, list.id, input.itemId))) throw itemNotFound();
    return { changed: false, isChecked: checked, revision: list.revision };
  });
}

/**
 * Marca o desmarca un elemento de una lista ya bloqueada y termina la escritura; `null` si no estaba en el
 * estado contrario. También la usa quien no tiene contexto de hogar (`on-reminder-completed.ts`), con
 * `memberId: null` si no se puede decir quién lo hizo.
 */
export async function changeChecked(source: TxSource, list: ListRow, itemId: string, checked: boolean, memberId: string | null): Promise<number | null> {
  const { db: tx, now, householdId, actor = { kind: "system", memberId: null } } = source;
  const result = await tx
    .updateTable("lists_item")
    .set(checked ? { isChecked: true, checkedByMemberId: memberId, checkedAt: now, updatedAt: now } : { isChecked: false, checkedByMemberId: null, checkedAt: null, updatedAt: now })
    .where("id", "=", itemId)
    .where("listId", "=", list.id)
    .where("isChecked", "=", !checked)
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return null;
  if (!checked) await releaseAssignees(tx, list, [itemId]);
  const revision = await bumpRevision(tx, list.id);
  await syncItemReminders(source, list, [itemId], { isUndone: !checked });
  await recordChanges(tx, source, [listChange(list), ...itemChanges([itemId], "UPSERT", list)]);
  const from = { householdId, db: tx, actor, now };
  // El evento dice siempre quién: sin nadie a quien atribuirlo, no hay evento.
  if (memberId !== null) await emitFrom(from, checked ? "lists.item.checked" : "lists.item.unchecked", { listId: list.id, itemId, memberId });
  if (checked) {
    const pending = await tx.selectFrom("lists_item").select("id").where("listId", "=", list.id).where("isChecked", "=", false).limit(1).executeTakeFirst();
    if (!pending) await emitFrom(from, "lists.list.completed", { listId: list.id });
  }
  return revision;
}

/**
 * Lo marcado conserva la asignación de quien ha salido o ya no ve la lista (es historia); al volver a
 * estar pendiente queda sin asignar (RF-LIS-15 CA2 y CA5). El hogar, bloqueado antes de mirar: una baja que
 * aún no se ha confirmado espera, y su manejador ya ve el elemento pendiente.
 */
export async function releaseAssignees(tx: TenantDb, list: ListRow, itemIds: readonly string[]): Promise<void> {
  if (itemIds.length === 0) return;
  await lockHousehold(tx);
  const audience = listAudience(list);
  await tx
    .updateTable("lists_item")
    .set({ assignedToMemberId: null })
    .where("id", "in", [...itemIds])
    .where("assignedToMemberId", "is not", null)
    .where((eb) =>
      eb.or([
        eb("assignedToMemberId", "in", eb.selectFrom("core_member").select("id").where("status", "<>", "ACTIVE")),
        ...(audience === null ? [] : [eb("assignedToMemberId", "not in", [...audience])]),
      ]),
    )
    .execute();
}

/** Reordena los elementos (RF-LIS-13): misma tolerancia que las listas (RF-LIS-04 CA2). */
export async function reorderItems(ctx: HouseholdContext, input: OrderInput & { listId: string }): Promise<{ reordered: number; revision: number }> {
  requirePermission(ctx, "lists.item.update");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const rows = await findItems(tx, list.id);
    const order = mergeOrder(rows.map((row) => row.id), input.order);
    const current = new Map(rows.map((row) => [row.id, row.sortOrder]));
    let index = 0;
    const changed: string[] = [];
    for (const id of order) {
      index += 1;
      if (current.get(id) === index) continue;
      changed.push(id);
      await tx.updateTable("lists_item").set({ sortOrder: index, updatedAt: ctx.now }).where("id", "=", id).where("listId", "=", list.id).execute();
    }
    if (changed.length === 0) return { reordered: order.length, revision: list.revision };
    const revision = await bumpRevision(tx, list.id);
    await recordChanges(tx, ctx, [listChange(list), ...itemChanges(changed, "UPSERT", list)]);
    return { reordered: order.length, revision };
  });
}

/**
 * «Vaciar marcados» (RF-LIS-11): BORRA los marcados y conserva la lista. Sin marcados,
 * `cleared: 0` (CA2). Se anota en la actividad si la lista es del hogar, con el número.
 */
export async function clearChecked(ctx: HouseholdContext, input: { listId: string }): Promise<{ cleared: number; revision: number }> {
  requirePermission(ctx, "lists.item.delete");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const rows = await tx.deleteFrom("lists_item").where("listId", "=", list.id).where("isChecked", "=", true).returning(["id", "photoAttachmentId"]).execute();
    const cleared = rows.length;
    if (cleared === 0) return { cleared, revision: list.revision };
    await releasePhotos(ctx, tx, rows);
    await cancelItemReminders(reminderSource(ctx, tx), rows.map((row) => row.id));
    const revision = await bumpRevision(tx, list.id);
    await recordChanges(tx, ctx, [listChange(list), ...itemChanges(rows.map((row) => row.id), "DELETE", list)]);
    await emitForList(ctx, tx, list, "lists.list.checkedCleared", { listId: list.id, cleared }, { summaryParams: { name: list.name, count: cleared } });
    return { cleared, revision };
  });
}

/** «Desmarcar todo» (RF-LIS-12): una sola sentencia sobre los marcados; se conservan las asignaciones de quien sigue en el hogar. */
export async function resetList(ctx: HouseholdContext, input: { listId: string }): Promise<{ reset: number; revision: number }> {
  requirePermission(ctx, "lists.item.check");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const rows = await tx
      .updateTable("lists_item")
      .set({ isChecked: false, checkedByMemberId: null, checkedAt: null, updatedAt: ctx.now })
      .where("listId", "=", list.id)
      .where("isChecked", "=", true)
      .returning("id")
      .execute();
    const reset = rows.length;
    if (reset === 0) return { reset, revision: list.revision };
    const ids = rows.map((row) => row.id);
    await releaseAssignees(tx, list, ids);
    const revision = await bumpRevision(tx, list.id);
    await syncItemReminders(reminderSource(ctx, tx), list, ids, { isUndone: true });
    await recordChanges(tx, ctx, [listChange(list), ...itemChanges(rows.map((row) => row.id), "UPSERT", list)]);
    await emit(ctx, "lists.list.reset", { listId: list.id, reset, source: "manual" }, { tx });
    return { reset, revision };
  });
}
