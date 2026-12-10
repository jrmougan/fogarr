// Caché de consultas persistida (nivel `cache`, 05-clientes-y-api.md, apartados 6.1 y 6.2):
// lo último que se leyó de la API se guarda en la base local del servidor emparejado y se
// recupera al abrir la aplicación, para verlo sin conexión. Puro: la tabla y el reloj entran
// por parámetro.
//
// - Una fila (`query_cache`, clave `tanstack`) con la caché entera de TanStack Query. Se
//   escribe como mucho una vez por segundo (y al pasar a segundo plano) y es desechable:
//   leerla mal, o con otra revisión de la API, solo obliga a volver a pedir los datos.
// - Se borra con la base local al desvincular o al revocar el dispositivo (RF-NUC-157).
// - Caduca a los 7 días (`QUERY_CACHE_MAX_AGE_MS`).
import { hydrate, type QueryClient } from "@tanstack/react-query";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import { API_REVISION } from "@fogarr/api/revision";
import type { QueryCacheTable } from "@/core/db";

export const QUERY_CACHE_KEY = "tanstack";

/** Lo más viejo que se enseña sin conexión (05-clientes-y-api.md, apartado 6.1). */
export const QUERY_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Se escribe como mucho una vez cada tanto (cada cambio de una consulta avisa). */
export const QUERY_CACHE_SAVE_THROTTLE_MS = 1000;

/** Con otra revisión de la API (o de este formato) lo guardado no vale: se descarta. */
export const QUERY_CACHE_BUSTER = `cache-1-api-${API_REVISION}`;

export interface ThrottledPersister extends Persister {
  /** Escribe ya lo pendiente (al pasar a segundo plano o al desmontar). */
  flush(): void;
}

export interface PersisterOptions {
  throttleMs?: number;
  setTimer?: (task: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export function createSqlitePersister(table: QueryCacheTable, options: PersisterOptions = {}): ThrottledPersister {
  const throttleMs = options.throttleMs ?? QUERY_CACHE_SAVE_THROTTLE_MS;
  const setTimer = options.setTimer ?? ((task, ms) => setTimeout(task, ms));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let latest: PersistedClient | null = null;
  let timer: unknown = null;

  function write(): void {
    timer = null;
    const value = latest;
    latest = null;
    if (!value) return;
    try {
      table.set(QUERY_CACHE_KEY, JSON.stringify(value), new Date(value.timestamp).toISOString());
    } catch {
      // Base cerrada (desvincular, revocación) o llena: la caché es prescindible.
    }
  }

  return {
    persistClient(client) {
      latest = client;
      timer ??= setTimer(write, throttleMs);
    },
    restoreClient() {
      try {
        const row = table.get(QUERY_CACHE_KEY);
        return row ? (JSON.parse(row.value) as PersistedClient) : undefined;
      } catch {
        return undefined;
      }
    },
    removeClient() {
      latest = null;
      if (timer !== null) clearTimer(timer);
      timer = null;
      try {
        table.remove(QUERY_CACHE_KEY);
      } catch {
        // Ya no está.
      }
    },
    flush() {
      if (timer !== null) clearTimer(timer);
      write();
    },
  };
}

/**
 * Recupera lo guardado en la caché de consultas, DE FORMA SÍNCRONA (la base local lo es): la
 * conexión lo llama al abrir la base, antes de que se pinte ninguna pantalla. Lo caducado o de
 * otra revisión se borra. Devuelve si había algo que recuperar.
 */
export function restoreQueryCache(queryClient: QueryClient, table: QueryCacheTable, now: number = Date.now()): boolean {
  const persister = createSqlitePersister(table);
  const saved = persister.restoreClient() as PersistedClient | undefined;
  if (!saved) return false;
  if (!saved.timestamp || now - saved.timestamp > QUERY_CACHE_MAX_AGE_MS || saved.buster !== QUERY_CACHE_BUSTER) {
    void persister.removeClient();
    return false;
  }
  try {
    hydrate(queryClient, saved.clientState);
    return true;
  } catch {
    void persister.removeClient();
    return false;
  }
}
