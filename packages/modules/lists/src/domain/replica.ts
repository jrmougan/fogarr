import { cleanText } from "@fogarr/core/lib/text";
import { z } from "zod";
import { autoAssignAisle, isCustomAisle, isSystemAisle, normalizeAisle } from "./aisles";
import { capabilitiesOf } from "./list-types";
import { mergeOrder, sortByOrder } from "./ordering";
import { parseQuantity } from "./quantity";
import { normalizeItemUrl } from "./wish";
import {
  itemCheckResultSchema,
  itemCreateInputSchema,
  itemDeletedSchema,
  itemResultSchema,
  itemsReorderedSchema,
  itemUpdateInputSchema,
  LISTS_SYNC_SCHEMAS,
  orderInputSchema,
  type ListItem,
  type ListsSyncEntityType,
  type ListSnapshot,
  type ListSummary,
  type SyncList,
  type SyncSection,
} from "./types";

// Réplica local de Listas en la aplicación (docs/spec/03-listas.md, RF-LIS-17, RF-LIS-18 y
// apartado 6.6). Puro: sin base de datos, sin red y sin reloj.
//
// Lo que se ve es SIEMPRE la réplica (lo último que dijo el servidor) con las escrituras de la
// cola aplicadas encima, en orden. La réplica no se toca al escribir: una escritura que falla o se
// descarta deja de aplicarse y el cambio se deshace solo, y los cambios de otros miembros que
// llegan entretanto quedan por debajo de los propios sin enviar.
//
// Las reglas son las del servidor (`items.service.ts`, `lists.service.ts`) en lo que la aplicación
// puede saber. Lo que el servidor rechazaría por un límite o por un campo que el tipo no admite se
// pinta hasta que lo rechace.

// ---------------------------------------------------------------------------------------
// Filas replicadas

export type ListsChange = { [T in ListsSyncEntityType]: { entityType: T; data: z.infer<(typeof LISTS_SYNC_SCHEMAS)[T]> } }[ListsSyncEntityType];

/**
 * Una entidad de `GET …/sync`, validada. Los campos que esta versión no conoce se descartan y los
 * enumerados son abiertos, así que un servidor más nuevo no rompe nada. `null` si el tipo no se
 * conoce o los datos no validan: no se pinta, y la sincronización sigue.
 */
export function parseListsChange(entityType: string, data: unknown): ListsChange | null {
  if (!Object.hasOwn(LISTS_SYNC_SCHEMAS, entityType)) return null;
  const parsed = LISTS_SYNC_SCHEMAS[entityType as ListsSyncEntityType].safeParse(data);
  return parsed.success ? ({ entityType, data: parsed.data } as ListsChange) : null;
}

/** Lo que hay en la réplica. El orden no importa. */
export interface ListsReplica {
  lists: readonly SyncList[];
  items: readonly ListItem[];
  /** Sin ellas (una réplica anterior a RF-LIS-24), las listas no tienen secciones. */
  sections?: readonly SyncSection[];
}

/** La réplica a partir de sus filas guardadas. */
export function listsReplicaFrom(rows: Iterable<{ entityType: string; data: unknown }>): ListsReplica {
  const lists: SyncList[] = [];
  const items: ListItem[] = [];
  const sections: SyncSection[] = [];
  for (const row of rows) {
    const change = parseListsChange(row.entityType, row.data);
    if (change?.entityType === "list") lists.push(change.data);
    else if (change?.entityType === "listItem") items.push(change.data);
    else if (change?.entityType === "listSection") sections.push(change.data);
    // Las propuestas (RF-LIS-36), los pasillos y los artículos frecuentes llegan con Listas, pero no
    // cambian ninguna lista: quien los pinta los lee de sus filas.
  }
  return { lists, items, sections };
}

// ---------------------------------------------------------------------------------------
// Escrituras de la cola

const inList = { listId: z.string() };
const inItem = { listId: z.string(), itemId: z.string() };

/** Entradas del contrato de lo que se encola (`offline: true`). En un alta encolada, el `id` es obligatorio. */
const WRITE_SCHEMAS = {
  "lists.items.create": itemCreateInputSchema.extend({ ...inList, id: z.string() }),
  "lists.items.update": itemUpdateInputSchema.extend(inItem),
  "lists.items.delete": z.object(inItem),
  "lists.items.check": z.object(inItem),
  "lists.items.uncheck": z.object(inItem),
  "lists.items.reorder": orderInputSchema.extend(inList),
  "lists.lists.reorder": orderInputSchema,
} as const;

export type ListsWriteProcedure = keyof typeof WRITE_SCHEMAS;

type WriteInput<P extends ListsWriteProcedure> = z.infer<(typeof WRITE_SCHEMAS)[P]>;

/** Una escritura reconocida. */
export type ListsWrite = { [P in ListsWriteProcedure]: { procedure: P; input: WriteInput<P>; sent: boolean } }[ListsWriteProcedure];

/**
 * Lo que hace falta de una entrada de la cola. `SENT`: ya confirmada y fuera de la cola, pero que
 * hay que seguir pintando hasta la sincronización siguiente (`keepUntilSync`, más abajo).
 */
export interface QueuedListsWrite {
  householdId: string;
  procedure: string;
  input: unknown;
  status: "PENDING" | "SENDING" | "FAILED" | "SENT";
}

/** `null` si no es una escritura de Listas o su entrada no tiene la forma del contrato. */
export function parseListsWrite(entry: Pick<QueuedListsWrite, "procedure" | "input"> & { status?: QueuedListsWrite["status"] }): ListsWrite | null {
  if (!Object.hasOwn(WRITE_SCHEMAS, entry.procedure)) return null;
  const parsed = WRITE_SCHEMAS[entry.procedure as ListsWriteProcedure].safeParse(entry.input);
  return parsed.success ? ({ procedure: entry.procedure, input: parsed.data, sent: entry.status === "SENT" } as ListsWrite) : null;
}

/** Las escrituras de un hogar que hay que pintar, en el orden de la cola. Las `FAILED`, no. */
export function listsWritesOf(entries: readonly QueuedListsWrite[], householdId: string): ListsWrite[] {
  return entries.flatMap((entry) => {
    if (entry.status === "FAILED" || entry.householdId !== householdId) return [];
    const write = parseListsWrite(entry);
    return write ? [write] : [];
  });
}

export interface ReplicaContext {
  /** Miembro de quien usa la aplicación: autor de lo que escribe y dueño de `myPendingCount`. */
  memberId: string;
  /** Instante ISO con el que se pintan los cambios aún sin confirmar. */
  now: string;
}

// ---------------------------------------------------------------------------------------
// Proyección: réplica + cola

/** Lo que se ve. De aquí salen el índice (`listIndex`) y el detalle (`listSnapshotOf`). */
export interface ListsView {
  memberId: string;
  lists: ReadonlyMap<string, SyncList>;
  /** Elementos de cada lista, sin ordenar. Sin los huérfanos: los de una lista que no está. */
  items: ReadonlyMap<string, ReadonlyMap<string, ListItem>>;
  /** Elementos con algún cambio sin enviar (RF-LIS-18 CA4). Una reordenación no señala elementos. */
  pendingItemIds: ReadonlySet<string>;
  /** Listas con algún cambio sin enviar en sus elementos, reordenarlos y borrarlos incluidos. */
  pendingListIds: ReadonlySet<string>;
  /** Todas las secciones, sin ordenar. Cambiarlas exige conexión: no hay nada suyo en la cola. */
  sections?: readonly SyncSection[];
}

/** Aquí no se sabe si un pasillo propio existe en el hogar: basta con que lo parezca. */
const isAisleKey = (key: string) => isSystemAisle(key) || isCustomAisle(key);
const urlOf = (value: string | null | undefined): string | null => {
  const url = normalizeItemUrl(value);
  return url.kind === "set" ? url.url : null;
};
const textOf = (value: string | null | undefined): string | null => value?.trim() || null;
const quantityOf = (value: string | number | null | undefined): string | null => (value === null || value === undefined ? null : parseQuantity(value));

function createdItem(list: SyncList, siblings: Iterable<ListItem>, input: WriteInput<"lists.items.create">, context: ReplicaContext): ListItem | null {
  const name = cleanText(input.name);
  if (name === "") return null;
  // Sin `aisleKey` se autoasigna; con `null` o "", sin pasillo (RF-LIS-14 CA1).
  const aisle = normalizeAisle(input.aisleKey, isAisleKey);
  let sortOrder = 0;
  for (const item of siblings) sortOrder = Math.max(sortOrder, item.sortOrder);
  return {
    id: input.id,
    listId: list.id,
    name,
    quantity: quantityOf(input.quantity),
    unit: textOf(input.unit),
    note: textOf(input.note),
    aisleKey: !capabilitiesOf(list.type).aisles || aisle.kind === "invalid" ? null : aisle.kind === "auto" ? autoAssignAisle(name) : aisle.key,
    isChecked: false,
    checkedByMemberId: null,
    checkedAt: null,
    assignedToMemberId: input.assignedToMemberId ?? null,
    sortOrder: sortOrder + 1,
    createdByMemberId: context.memberId,
    createdAt: context.now,
    updatedAt: context.now,
    sectionId: input.sectionId ?? null,
    url: urlOf(input.url),
    estimatedPriceCents: input.estimatedPriceCents ?? null,
    photoAttachmentId: null,
    dueDate: input.dueDate ?? null,
  };
}

/** Campo a campo (RF-LIS-09 CA1): solo cambia lo que viene; `null` borra el campo. */
function updatedItem(list: SyncList, item: ListItem, input: WriteInput<"lists.items.update">, context: ReplicaContext): ListItem {
  const next: ListItem = { ...item };
  if (input.name !== undefined) next.name = cleanText(input.name) || item.name;
  if (input.quantity !== undefined) next.quantity = quantityOf(input.quantity);
  if (input.unit !== undefined) next.unit = textOf(input.unit);
  if (input.note !== undefined) next.note = textOf(input.note);
  if (input.assignedToMemberId !== undefined) next.assignedToMemberId = input.assignedToMemberId;
  if (input.sectionId !== undefined) next.sectionId = input.sectionId;
  if (input.url !== undefined) next.url = urlOf(input.url);
  if (input.estimatedPriceCents !== undefined) next.estimatedPriceCents = input.estimatedPriceCents;
  if (input.photoAttachmentId !== undefined) next.photoAttachmentId = input.photoAttachmentId;
  if (input.dueDate !== undefined) next.dueDate = input.dueDate;
  const aisle = normalizeAisle(input.aisleKey, isAisleKey);
  if (capabilitiesOf(list.type).aisles) {
    if (aisle.kind === "set") next.aisleKey = aisle.key;
    // Renombrar no recalcula el pasillo, salvo que no tuviera (RF-LIS-14 CA4).
    else if (aisle.kind === "auto" && item.aisleKey === null && next.name !== item.name) next.aisleKey = autoAssignAisle(next.name);
  }
  const changed = (Object.keys(next) as (keyof ListItem)[]).some((field) => next[field] !== item[field]);
  return changed ? { ...next, updatedAt: context.now } : item;
}

/** Intención (RF-LIS-10 CA1): lo que ya está como se pide no cambia, ni su autor ni su fecha. */
function withChecked(item: ListItem, checked: boolean, context: ReplicaContext): ListItem {
  if (item.isChecked === checked) return item;
  return checked
    ? { ...item, isChecked: true, checkedByMemberId: context.memberId, checkedAt: context.now, updatedAt: context.now }
    : { ...item, isChecked: false, checkedByMemberId: null, checkedAt: null, updatedAt: context.now };
}

/**
 * La réplica con las escrituras de la cola encima, en orden. No hacen nada las que apuntan a una
 * lista que no está o está archivada, ni editar, marcar o borrar un elemento que ya no existe
 * (RF-LIS-18 CA3: un borrado gana a cualquier edición). Un alta cuyo `id` ya ha llegado por la
 * sincronización no lo duplica ni lo cambia.
 */
export function projectLists(replica: ListsReplica, writes: readonly ListsWrite[], context: ReplicaContext): ListsView {
  const lists = new Map(replica.lists.map((list) => [list.id, list]));
  const items = new Map(replica.lists.map((list) => [list.id, new Map<string, ListItem>()]));
  for (const item of replica.items) items.get(item.listId)?.set(item.id, item);
  const pendingItemIds = new Set<string>();
  const pendingListIds = new Set<string>();

  for (const write of writes) {
    if (write.procedure === "lists.lists.reorder") {
      // Solo las activas, como el servidor; `updatedAt` no cambia (RF-LIS-04).
      const active = sortByOrder([...lists.values()].filter((list) => list.archivedAt === null));
      mergeOrder(active.map((list) => list.id), write.input.order).forEach((id, index) => {
        const list = lists.get(id);
        if (list) lists.set(id, { ...list, sortOrder: index + 1 });
      });
      continue;
    }
    const list = lists.get(write.input.listId);
    const siblings = items.get(write.input.listId);
    if (!list || !siblings || list.archivedAt !== null) continue;
    if (!write.sent) pendingListIds.add(list.id);

    if (write.procedure === "lists.items.reorder") {
      mergeOrder(sortByOrder([...siblings.values()]).map((item) => item.id), write.input.order).forEach((id, index) => {
        const item = siblings.get(id);
        if (item && item.sortOrder !== index + 1) siblings.set(id, { ...item, sortOrder: index + 1, updatedAt: context.now });
      });
      continue;
    }
    if (write.procedure === "lists.items.create") {
      const { id } = write.input;
      if (![...items.values()].some((others) => others.has(id))) {
        const item = createdItem(list, siblings.values(), write.input, context);
        if (item) siblings.set(id, item);
      }
      if (siblings.has(id) && !write.sent) pendingItemIds.add(id);
      continue;
    }
    const { itemId } = write.input;
    const item = siblings.get(itemId);
    if (!item) continue;
    if (write.procedure === "lists.items.delete") {
      siblings.delete(itemId);
      pendingItemIds.delete(itemId);
      continue;
    }
    siblings.set(
      itemId,
      write.procedure === "lists.items.update" ? updatedItem(list, item, write.input, context) : withChecked(item, write.procedure === "lists.items.check", context),
    );
    if (!write.sent) pendingItemIds.add(itemId);
  }
  return { memberId: context.memberId, lists, items, pendingItemIds, pendingListIds, sections: replica.sections ?? [] };
}

/** Los recuentos que el servidor calcula en `countItems` (RF-LIS-05 CA1), sobre lo que se ve. */
function summaryOf(view: ListsView, list: SyncList): ListSummary {
  const items = [...(view.items.get(list.id)?.values() ?? [])];
  const pending = items.filter((item) => !item.isChecked);
  const assignees = new Set(pending.flatMap((item) => (item.assignedToMemberId === null ? [] : [item.assignedToMemberId])));
  return {
    ...list,
    itemCount: items.length,
    checkedCount: items.length - pending.length,
    myPendingCount: pending.filter((item) => item.assignedToMemberId === view.memberId).length,
    pendingAssigneeIds: [...assignees].sort(),
  };
}

/**
 * Índice (`lists.lists.list`): las activas o las archivadas, en su orden. No se filtra por
 * visibilidad: la réplica solo tiene lo que el servidor dijo que este miembro ve, y una versión
 * antigua no debe ocultar una visibilidad que aún no conoce.
 */
export function listIndex(view: ListsView, filter: { archived?: boolean; type?: string } = {}): ListSummary[] {
  const archived = filter.archived ?? false;
  const lists = [...view.lists.values()].filter((list) => (list.archivedAt !== null) === archived && (filter.type === undefined || list.type === filter.type));
  return sortByOrder(lists).map((list) => summaryOf(view, list));
}

/** Detalle (`lists.lists.get`), o `null` si la lista no está en la réplica. `revision` es la replicada. */
export function listSnapshotOf(view: ListsView, listId: string): ListSnapshot | null {
  const list = view.lists.get(listId);
  if (!list) return null;
  return { list: summaryOf(view, list), items: sortByOrder([...(view.items.get(listId)?.values() ?? [])]), sections: sortByOrder((view.sections ?? []).filter((section) => section.listId === listId)).map(({ id, name, sortOrder }) => ({ id, name, sortOrder })), revision: list.revision };
}

// ---------------------------------------------------------------------------------------
// Confirmación

/** Lo que hay que leer de la réplica para confirmar una escritura. */
export function targetOf(write: ListsWrite): { listId: string | null; itemId: string | null } {
  if (write.procedure === "lists.lists.reorder") return { listId: null, itemId: null };
  const { input } = write;
  return { listId: input.listId, itemId: "itemId" in input ? input.itemId : "id" in input ? input.id : null };
}

export interface ListsConfirmation {
  /** Elemento que escribir en la réplica. */
  upsert: ListItem | null;
  /** Elemento que quitar de la réplica. */
  deleteId: string | null;
  /**
   * La respuesta no dice cómo ha quedado la réplica: la aplicación sigue pasando esta escritura a
   * `listsWritesOf`, en su sitio y como `SENT`, hasta que termine un ciclo de sincronización
   * EMPEZADO después de la respuesta. Basta tenerla en memoria.
   */
  keepUntilSync: boolean;
}

const NOTHING: ListsConfirmation = { upsert: null, deleteId: null, keepUntilSync: false };

/**
 * El servidor ha confirmado una escritura: qué cambiar en la réplica, en la misma transacción que
 * la saca de la cola, para que no parpadee hasta la sincronización siguiente. `current` es lo
 * replicado ahora, SIN la cola (`targetOf` dice qué leer).
 *
 *  - Solo si la respuesta es posterior a la lista replicada (`revision` mayor): si no, la réplica
 *    ya la incluye, o sabe algo más nuevo (p. ej. que otro borró el elemento después).
 *  - La `revision` de la lista replicada NO se toca: es la que dice qué ha traído la
 *    sincronización. Así valen varias confirmaciones seguidas, y la siguiente sincronización,
 *    que volverá a traer estas entidades, manda.
 *  - Si la lista ya no está (se borró, o dejó de verse), nada.
 *  - El elemento se guarda con la generación mayor entre la de la fila de su lista y la suya si ya
 *    estaba, NUNCA con la del estado: durante una instantánea a medias, un elemento borrado antes
 *    de que empezara quedaría con la generación nueva y no se barrería jamás.
 *
 * Las reordenaciones no se escriben en la réplica. El orden que calcula el servidor depende de los
 * elementos que él tiene, y solo anota los que cambian de puesto: uno mal colocado aquí no
 * volvería a llegar. La de listas, además, responde sin revisión con la que comparar.
 */
export function confirmListsWrite(
  current: { list: SyncList | null; item: ListItem | null },
  write: ListsWrite,
  result: unknown,
  context: ReplicaContext,
): ListsConfirmation {
  if (write.procedure === "lists.lists.reorder") return { ...NOTHING, keepUntilSync: true };
  const { list, item } = current;
  if (!list) return NOTHING;
  const isNews = (revision: number) => revision > list.revision;

  switch (write.procedure) {
    case "lists.items.create":
    case "lists.items.update": {
      const parsed = itemResultSchema.safeParse(result);
      if (!parsed.success || !isNews(parsed.data.revision) || parsed.data.item.listId !== list.id) return NOTHING;
      // Segunda red: entre dos páginas, el elemento replicado puede ser más nuevo que su lista.
      if (item && item.updatedAt > parsed.data.item.updatedAt) return NOTHING;
      return { ...NOTHING, upsert: parsed.data.item };
    }
    case "lists.items.delete": {
      const parsed = itemDeletedSchema.safeParse(result);
      return parsed.success && isNews(parsed.data.revision) && item ? { ...NOTHING, deleteId: item.id } : NOTHING;
    }
    case "lists.items.check":
    case "lists.items.uncheck": {
      const parsed = itemCheckResultSchema.safeParse(result);
      if (!parsed.success || !isNews(parsed.data.revision) || !item || item.isChecked === parsed.data.isChecked) return NOTHING;
      const next = withChecked(item, parsed.data.isChecked, context);
      return {
        ...NOTHING,
        upsert: {
          ...next,
          // `changed: false`: ya lo había hecho otro, y la respuesta no dice quién ni cuándo.
          ...(parsed.data.changed ? {} : { checkedByMemberId: null, checkedAt: null }),
          // La hora es la del teléfono: no puede pasar por la del servidor en la comparación de arriba.
          updatedAt: item.updatedAt,
        },
      };
    }
    case "lists.items.reorder": {
      const parsed = itemsReorderedSchema.safeParse(result);
      return { ...NOTHING, keepUntilSync: parsed.success && isNews(parsed.data.revision) };
    }
  }
}
