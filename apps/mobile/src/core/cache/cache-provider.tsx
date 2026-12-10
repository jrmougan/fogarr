import { useEffect, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { persistQueryClientSubscribe } from "@tanstack/react-query-persist-client";
import type { QueryCacheTable } from "@/core/db";
import { onBackground } from "./network";
import { createSqlitePersister, QUERY_CACHE_BUSTER } from "./persister";

/**
 * Guarda la caché de consultas en la base local del servidor emparejado mientras exista
 * (nivel `cache`). Lo guardado lo recupera la conexión al abrir la base (`restoreQueryCache`),
 * antes de pintar nada. Pinta siempre lo de dentro: sin servidor emparejado no guarda nada.
 */
export function QueryCachePersistence({ table, children }: { table: QueryCacheTable | null; children: ReactNode }) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!table) return;
    const persister = createSqlitePersister(table);
    const unsubscribe = persistQueryClientSubscribe({ queryClient, persister, buster: QUERY_CACHE_BUSTER });
    const stopBackground = onBackground(() => persister.flush());
    return () => {
      unsubscribe();
      stopBackground();
      persister.flush();
    };
  }, [queryClient, table]);

  return children;
}
