// Datos de Listas en la aplicación: lecturas de la API (guardadas en la caché persistida,
// nivel `cache`) con las escrituras de la cola aplicadas encima (`pending-writes.ts`), y las
// escrituras de elementos por la cola (`@/core/outbox`), con o sin conexión (RF-LIS-18).
//
// Diferencia con la web: aquí TODA escritura de elementos (añadir, marcar, desmarcar, editar y
// borrar) pasa por la cola, también con conexión: un solo camino, el mismo `Idempotency-Key`
// en cada reintento y el mismo cambio optimista. Las de las listas (crear, editar, archivar,
// borrar, vaciar y desmarcar todo) exigen conexión (RF-LIS-18 CA5) y van directas.
import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { createId } from "@fogarr/core/lib/ids";
import { useListsApi } from "@fogarr/module-lists/client/api";
import { LIST_POLL_MS } from "@fogarr/module-lists/client/use-lists";
import type { ListSnapshot, ListSummary } from "@fogarr/module-lists/domain/types";
import { useOnline } from "@/core/cache";
import { useOutbox, type SentHandler } from "@/core/outbox";
import {
  applyWrites,
  confirmQueuedWrite,
  failedWritesFor,
  waitingWritesFor,
  ITEM_PROCEDURES,
  listOfWrite,
  listsWithPendingWrites,
  pendingWritesFor,
} from "./pending-writes";

/**
 * Cada cuánto se vuelve a pedir la lista abierta (RF-LIS-16 CA3, aplicación: 15 s mientras la
 * pantalla está abierta). Sin conexión no se pide (las consultas esperan a la red).
 */
export const APP_LIST_POLL_MS = 15_000;

/** Lo que se precarga del índice para verlo sin conexión: como mucho tantas listas (pendiente de confirmar). */
export const PREFETCH_LISTS_MAX = 30;

/** Una instantánea precargada no se vuelve a pedir antes de esto. */
const PREFETCH_STALE_MS = 60_000;

const nowIso = () => new Date().toISOString();

/** Lista abierta: lo último del servidor con lo que sigue en la cola encima. */
export function useListView(householdId: string, listId: string, memberId: string) {
  const api = useListsApi();
  const online = useOnline();
  const query = useQuery(
    api.lists.get.queryOptions({ input: { householdId, listId }, staleTime: 0, refetchInterval: APP_LIST_POLL_MS, refetchOnWindowFocus: true }),
  );
  const { entries } = useOutbox();
  const writes = useMemo(() => pendingWritesFor(entries, householdId, listId), [entries, householdId, listId]);
  const failed = useMemo(() => failedWritesFor(entries, householdId, listId), [entries, householdId, listId]);
  const waiting = useMemo(() => waitingWritesFor(entries, householdId, listId, online), [entries, householdId, listId, online]);
  const view = useMemo(() => (query.data ? applyWrites(query.data, writes, { memberId, now: nowIso() }) : null), [query.data, writes, memberId]);
  return {
    query,
    snapshot: view?.snapshot ?? null,
    pendingItemIds: view?.pendingItemIds ?? new Set<string>(),
    failedCount: failed,
    /** Cambios de la lista que esperan a poder enviarse (aviso neutro; los fallidos van aparte). */
    waitingCount: waiting,
    online,
    /** Cuándo llegó lo que se ve del servidor (para «actualizado hace N min»). */
    updatedAt: query.dataUpdatedAt > 0 ? query.dataUpdatedAt : null,
  };
}

/**
 * Instantáneas de las listas activas del índice, para tenerlas sin conexión aunque no se hayan
 * abierto (RF-LIS-17 CA1, sin réplica: con la caché persistida). Se piden al ver el índice o el
 * widget del panel, con conexión, y no más de una vez por minuto.
 */
export function useListSnapshots(householdId: string, lists: readonly Pick<ListSummary, "id" | "archivedAt">[]) {
  const api = useListsApi();
  const active = lists.filter((list) => list.archivedAt === null).slice(0, PREFETCH_LISTS_MAX);
  return useQueries({
    queries: active.map((list) => api.lists.get.queryOptions({ input: { householdId, listId: list.id }, staleTime: PREFETCH_STALE_MS })),
  });
}

/**
 * Índice de listas (RF-LIS-05) con los recuentos al día de lo que sigue en la cola: si una
 * lista tiene cambios sin enviar y su instantánea está guardada, cuenta sobre ella.
 */
export function useListsIndex(householdId: string, memberId: string, options: { archived?: boolean } = {}) {
  const api = useListsApi();
  const online = useOnline();
  const query = useQuery(
    api.lists.list.queryOptions({
      input: { householdId, ...(options.archived ? { archived: "true" as const } : {}) },
      staleTime: 0,
      refetchInterval: LIST_POLL_MS,
      refetchOnWindowFocus: true,
    }),
  );
  const lists = useMemo(() => query.data?.items ?? [], [query.data]);
  const snapshots = useListSnapshots(householdId, options.archived ? [] : lists);
  const { entries } = useOutbox();
  const items = useMemo(() => {
    const pending = listsWithPendingWrites(entries, householdId);
    const byId = new Map<string, ListSnapshot>();
    for (const result of snapshots) if (result.data) byId.set(result.data.list.id, result.data);
    return lists.map((list) => {
      const snapshot = byId.get(list.id);
      if (!snapshot || !pending.has(list.id)) return list;
      const view = applyWrites(snapshot, pendingWritesFor(entries, householdId, list.id), { memberId, now: nowIso() });
      return { ...list, itemCount: view.snapshot.list.itemCount, checkedCount: view.snapshot.list.checkedCount };
    });
  }, [entries, householdId, lists, memberId, snapshots]);
  return { query, items, online, updatedAt: query.dataUpdatedAt > 0 ? query.dataUpdatedAt : null };
}

export interface ItemDraft {
  name: string;
  quantity: string | null;
  unit: string | null;
}

export interface ItemChanges {
  name?: string;
  quantity?: string | null;
  unit?: string | null;
  note?: string | null;
  aisleKey?: string | null;
  assignedToMemberId?: string | null;
}

/**
 * Escrituras de elementos por la cola. Cada una lleva su `Idempotency-Key` (la pone la cola) y
 * las altas, un `id` generado aquí (RF-LIS-07 CA5, RF-LIS-18 CA1): un marcado posterior del
 * mismo elemento se encadena sin esperar al servidor.
 */
export function useItemWrites(householdId: string, list: { id: string; name: string }) {
  const outbox = useOutbox();
  return useMemo(() => {
    const base = { householdId, listId: list.id };
    const enqueue = (procedure: string, input: Record<string, unknown>, key: string, name: string) =>
      outbox.enqueue({ householdId, procedure, input: { ...base, ...input }, display: { key, values: { name, list: list.name } } });
    return {
      available: outbox.active,
      add(draft: ItemDraft) {
        const id = createId();
        return enqueue(
          ITEM_PROCEDURES.create,
          { id, name: draft.name, ...(draft.quantity ? { quantity: draft.quantity } : {}), ...(draft.unit ? { unit: draft.unit } : {}) },
          "lists.outbox.add",
          draft.name,
        );
      },
      setChecked(item: { id: string; name: string }, checked: boolean) {
        return enqueue(checked ? ITEM_PROCEDURES.check : ITEM_PROCEDURES.uncheck, { itemId: item.id }, checked ? "lists.outbox.check" : "lists.outbox.uncheck", item.name);
      },
      update(item: { id: string; name: string }, changes: ItemChanges) {
        return enqueue(ITEM_PROCEDURES.update, { itemId: item.id, ...changes }, "lists.outbox.update", changes.name ?? item.name);
      },
      remove(item: { id: string; name: string }) {
        return enqueue(ITEM_PROCEDURES.delete, { itemId: item.id }, "lists.outbox.remove", item.name);
      },
    };
  }, [householdId, list.id, list.name, outbox]);
}

/**
 * El servidor confirmó una escritura de elementos: la instantánea guardada de su lista pasa a
 * incluirla ya (sin parpadeo hasta la lectura siguiente, que la cola pide al terminar).
 */
export const onListsSent: SentHandler = ({ entry, result, queryClient, api }) => {
  const listId = listOfWrite(entry);
  if (!listId) return;
  const queryKey = api.lists.lists.get.queryKey({ input: { householdId: entry.householdId, listId } });
  const current = queryClient.getQueryData<ListSnapshot>(queryKey);
  if (!current) return;
  // Quién marcó no se sabe aquí: lo pone la lectura siguiente, que la cola pide al terminar.
  const next = confirmQueuedWrite(current, entry, result, { memberId: null, now: nowIso() });
  if (next) queryClient.setQueryData(queryKey, next);
};
