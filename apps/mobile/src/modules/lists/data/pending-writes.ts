// Cambio OPTIMISTA de Listas en la aplicación (RF-LIS-07 CA1, RF-LIS-10, RF-LIS-18; 05-clientes-
// y-api.md, apartado 6.4). Puro: sin React ni red.
//
// Lo que se ve de una lista es lo último que dijo el servidor (la instantánea, guardada en la
// caché de consultas) MÁS las escrituras de esa lista que siguen en la cola de escrituras
// (`@/core/outbox`), aplicadas en orden. Así el cambio optimista sobrevive a cerrar la
// aplicación y se deshace solo: una escritura que falla (`FAILED`) o se descarta deja de
// aplicarse, y la lectura siguiente del servidor pone lo que haya de verdad.
//
// Las reglas son las del servidor, en sus casos sencillos: marcar y desmarcar son
// intenciones (RF-LIS-10), una alta con el `id` de un elemento que ya está no repite nada, el
// pasillo se autoasigna como en el servidor (RF-LIS-14 CA1 y CA4), y un elemento que ya no
// existe no se toca (el servidor responderá 404 y la cola lo descartará).
import { autoAssignAisle } from "@fogarr/module-lists/domain/aisles";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { parseQuantity } from "@fogarr/module-lists/domain/quantity";
import type { ListItem, ListSnapshot } from "@fogarr/module-lists/domain/types";

/** Procedimientos de elementos que la aplicación encola (todos `offline: true` en el contrato). */
export const ITEM_PROCEDURES = {
  create: "lists.items.create",
  update: "lists.items.update",
  delete: "lists.items.delete",
  check: "lists.items.check",
  uncheck: "lists.items.uncheck",
} as const;

export type ItemProcedure = (typeof ITEM_PROCEDURES)[keyof typeof ITEM_PROCEDURES];

const PROCEDURES: ReadonlySet<string> = new Set(Object.values(ITEM_PROCEDURES));

export const isItemProcedure = (procedure: string): procedure is ItemProcedure => PROCEDURES.has(procedure);

/** Lo que hace falta de una escritura de la cola (`OutboxEntry`). */
export interface QueuedWrite {
  id: string;
  householdId: string;
  procedure: string;
  input: unknown;
  status: "PENDING" | "SENDING" | "FAILED";
  /** Envíos ya intentados (0 si aún no ha salido nunca). */
  attempts?: number;
}

/** Una escritura de elementos ya reconocida. */
export interface ItemWrite {
  procedure: ItemProcedure;
  input: Record<string, unknown> & { listId: string };
}

function asItemWrite(write: Pick<QueuedWrite, "procedure" | "input">): ItemWrite | null {
  if (!isItemProcedure(write.procedure)) return null;
  const input = write.input;
  if (typeof input !== "object" || input === null || typeof (input as { listId?: unknown }).listId !== "string") return null;
  return { procedure: write.procedure, input: input as ItemWrite["input"] };
}

/** Escritura de elementos de una lista que aún hay que pintar: las pendientes y las que se envían, no las fallidas. */
export function pendingWritesFor(entries: readonly QueuedWrite[], householdId: string, listId: string): ItemWrite[] {
  return entries.flatMap((entry) => {
    if (entry.status === "FAILED" || entry.householdId !== householdId) return [];
    const write = asItemWrite(entry);
    return write && write.input.listId === listId ? [write] : [];
  });
}

/** Cuántas escrituras de una lista han fallado (se avisan y se ven en «Pendientes»). */
export function failedWritesFor(entries: readonly QueuedWrite[], householdId: string, listId: string): number {
  return entries.filter((entry) => entry.status === "FAILED" && entry.householdId === householdId && asItemWrite(entry)?.input.listId === listId).length;
}

/**
 * Cuántas escrituras de una lista ESPERAN a poder enviarse (RF-LIS-18 CA4): sin conexión,
 * todas las que no han fallado; con conexión, las que ya intentaron salir y no pudieron (p. ej.
 * el servidor no responde). Lo que sale al momento con conexión no cuenta: no hay nada que avisar.
 */
export function waitingWritesFor(entries: readonly QueuedWrite[], householdId: string, listId: string, online: boolean): number {
  return entries.filter(
    (entry) =>
      entry.status !== "FAILED" &&
      entry.householdId === householdId &&
      asItemWrite(entry)?.input.listId === listId &&
      (!online || (entry.attempts ?? 0) > 0),
  ).length;
}

/** Listas con escrituras de elementos aún en la cola (pendientes o enviándose). */
export function listsWithPendingWrites(entries: readonly QueuedWrite[], householdId: string): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.status === "FAILED" || entry.householdId !== householdId) continue;
    const write = asItemWrite(entry);
    if (write) ids.add(write.input.listId);
  }
  return ids;
}

export interface ApplyContext {
  /** Miembro de quien escribe (autor de un marcado o de un alta); `null` si no se sabe aquí. */
  memberId: string | null;
  /** Instante ISO del cambio optimista. */
  now: string;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const has = (input: object, key: string) => Object.prototype.hasOwnProperty.call(input, key);
const itemIdOf = (input: Record<string, unknown>) => (typeof input["itemId"] === "string" ? input["itemId"] : null);

function quantityOf(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  return parseQuantity(value);
}

function withCounts(snapshot: ListSnapshot, items: ListItem[]): ListSnapshot {
  const checkedCount = items.filter((item) => item.isChecked).length;
  return { ...snapshot, items, list: { ...snapshot.list, itemCount: items.length, checkedCount } };
}

function setChecked(item: ListItem, checked: boolean, context: ApplyContext): ListItem {
  // Intención (RF-LIS-10 CA1): lo que ya está como se pide no cambia, ni su autor ni su fecha.
  if (item.isChecked === checked) return item;
  return checked
    ? { ...item, isChecked: true, checkedByMemberId: context.memberId, checkedAt: context.now }
    : { ...item, isChecked: false, checkedByMemberId: null, checkedAt: null };
}

function created(snapshot: ListSnapshot, input: Record<string, unknown>, context: ApplyContext): ListItem | null {
  const id = typeof input["id"] === "string" ? input["id"] : null;
  const name = text(input["name"]);
  if (!id || !name) return null;
  const aisles = capabilitiesOf(snapshot.list.type).aisles;
  // Sin `aisleKey` en la petición, el servidor lo autoasigna; con `null` o "", sin pasillo (RF-LIS-14 CA1).
  const aisleKey = has(input, "aisleKey") ? text(input["aisleKey"]) : aisles ? autoAssignAisle(name) : null;
  return {
    id,
    listId: snapshot.list.id,
    name,
    quantity: quantityOf(input["quantity"]),
    unit: text(input["unit"]),
    note: text(input["note"]),
    aisleKey,
    isChecked: false,
    checkedByMemberId: null,
    checkedAt: null,
    assignedToMemberId: text(input["assignedToMemberId"]),
    sortOrder: Math.max(0, ...snapshot.items.map((item) => item.sortOrder)) + 1,
    createdByMemberId: context.memberId,
    createdAt: context.now,
    updatedAt: context.now,
  };
}

function updated(item: ListItem, input: Record<string, unknown>, listType: string, context: ApplyContext): ListItem {
  const next: ListItem = { ...item, updatedAt: context.now };
  const name = has(input, "name") ? text(input["name"]) : null;
  if (name) next.name = name;
  if (has(input, "quantity")) next.quantity = quantityOf(input["quantity"]);
  if (has(input, "unit")) next.unit = text(input["unit"]);
  if (has(input, "note")) next.note = text(input["note"]);
  if (has(input, "assignedToMemberId")) next.assignedToMemberId = text(input["assignedToMemberId"]);
  if (has(input, "aisleKey")) next.aisleKey = text(input["aisleKey"]);
  else if (name && item.aisleKey === null && capabilitiesOf(listType).aisles) {
    // Renombrar no recalcula el pasillo, salvo que no tuviera (RF-LIS-14 CA4).
    next.aisleKey = autoAssignAisle(name);
  }
  return next;
}

/** Aplica UNA escritura a la instantánea. Lo que no se reconoce o no encuentra su elemento no cambia nada. */
export function applyWrite(snapshot: ListSnapshot, write: ItemWrite, context: ApplyContext): ListSnapshot {
  if (write.input.listId !== snapshot.list.id) return snapshot;
  const { input } = write;
  if (write.procedure === ITEM_PROCEDURES.create) {
    const item = created(snapshot, input, context);
    if (!item || snapshot.items.some((existing) => existing.id === item.id)) return snapshot;
    return withCounts(snapshot, [...snapshot.items, item]);
  }
  const itemId = itemIdOf(input);
  if (!itemId || !snapshot.items.some((item) => item.id === itemId)) return snapshot;
  if (write.procedure === ITEM_PROCEDURES.delete) return withCounts(snapshot, snapshot.items.filter((item) => item.id !== itemId));
  const items = snapshot.items.map((item) => {
    if (item.id !== itemId) return item;
    if (write.procedure === ITEM_PROCEDURES.check) return setChecked(item, true, context);
    if (write.procedure === ITEM_PROCEDURES.uncheck) return setChecked(item, false, context);
    return updated(item, input, snapshot.list.type, context);
  });
  return withCounts(snapshot, items);
}

export interface PendingView {
  snapshot: ListSnapshot;
  /** Elementos con algún cambio aún sin enviar (el indicador «pendiente de enviar», RF-LIS-18 CA4). */
  pendingItemIds: ReadonlySet<string>;
}

/** Lo que se pinta: la instantánea del servidor con las escrituras de la cola aplicadas en orden. */
export function applyWrites(snapshot: ListSnapshot, writes: readonly ItemWrite[], context: ApplyContext): PendingView {
  const pendingItemIds = new Set<string>();
  let current = snapshot;
  for (const write of writes) {
    current = applyWrite(current, write, context);
    const id = write.procedure === ITEM_PROCEDURES.create ? write.input["id"] : write.input["itemId"];
    if (typeof id === "string") pendingItemIds.add(id);
  }
  return { snapshot: current, pendingItemIds };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function revisionOf(result: unknown): number | null {
  return isRecord(result) && typeof result["revision"] === "number" ? result["revision"] : null;
}

/**
 * El servidor confirmó una escritura: la instantánea guardada pasa a incluirla (con lo que
 * respondió: el elemento tal como quedó, o el resultado del marcado), para que no parpadee
 * entre que sale de la cola y llega la lectura siguiente. `null` si no es de esta lista.
 */
export function confirmWrite(snapshot: ListSnapshot, write: ItemWrite, result: unknown, context: ApplyContext): ListSnapshot | null {
  if (write.input.listId !== snapshot.list.id) return null;
  const revision = revisionOf(result);
  const base = revision !== null && revision > snapshot.revision ? { ...snapshot, revision } : snapshot;
  const serverItem = isRecord(result) && isRecord(result["item"]) ? (result["item"] as ListItem) : null;
  if ((write.procedure === ITEM_PROCEDURES.create || write.procedure === ITEM_PROCEDURES.update) && serverItem) {
    const exists = base.items.some((item) => item.id === serverItem.id);
    return withCounts(base, exists ? base.items.map((item) => (item.id === serverItem.id ? serverItem : item)) : [...base.items, serverItem]);
  }
  if (write.procedure === ITEM_PROCEDURES.check || write.procedure === ITEM_PROCEDURES.uncheck) {
    // Lo que dice el servidor manda: `changed: false` = ya estaba así (quizá por otro miembro).
    const checked = isRecord(result) && typeof result["isChecked"] === "boolean" ? result["isChecked"] : write.procedure === ITEM_PROCEDURES.check;
    return applyWrite(base, { ...write, procedure: checked ? ITEM_PROCEDURES.check : ITEM_PROCEDURES.uncheck }, context);
  }
  return applyWrite(base, write, context);
}

/** Como `confirmWrite`, desde una escritura de la cola cualquiera (`null` si no es de elementos). */
export function confirmQueuedWrite(snapshot: ListSnapshot, write: Pick<QueuedWrite, "procedure" | "input">, result: unknown, context: ApplyContext): ListSnapshot | null {
  const known = asItemWrite(write);
  return known ? confirmWrite(snapshot, known, result, context) : null;
}

/** Lista de una escritura de la cola, si es de elementos. */
export function listOfWrite(write: Pick<QueuedWrite, "procedure" | "input">): string | null {
  return asItemWrite(write)?.input.listId ?? null;
}
