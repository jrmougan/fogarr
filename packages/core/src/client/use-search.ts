import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SEARCH_DEBOUNCE_MS, SEARCH_MAX_LENGTH, SEARCH_MIN_LENGTH } from "../kernel/search-policy";
import { useCoreApi } from "./use-api-slice";

// Los paquetes compartidos no llevan los tipos del DOM ni los de Node; los temporizadores existen
// en los dos clientes.
declare function setTimeout(run: () => void, ms: number): unknown;
declare function clearTimeout(timer: unknown): void;

/**
 * Búsqueda en el hogar (`contract.core.search.query`, revisión 46; RF-NUC-120 y RF-NUC-121).
 * Espera `SEARCH_DEBOUNCE_MS` desde la última tecla y no pregunta con menos de
 * `SEARCH_MIN_LENGTH` caracteres. Al seguir escribiendo cambia la clave y la petición anterior se
 * cancela. `query` es lo que se ha buscado de verdad: mientras no coincida con lo escrito,
 * `isWaiting` es `true` y los resultados son de antes. `isOffline`: no hay red y no se ha preguntado.
 */
export function useHouseholdSearch(householdId: string, typed: string, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  const text = typed.trim().slice(0, SEARCH_MAX_LENGTH);
  const [query, setQuery] = useState(text);
  useEffect(() => {
    if (text === query) return;
    const timer = setTimeout(() => setQuery(text), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, query]);
  const searchable = query.length >= SEARCH_MIN_LENGTH;
  const result = useQuery({
    ...api.search.query.queryOptions({ input: { householdId, q: query } }),
    enabled: (options.enabled ?? true) && searchable && query === text,
    // Los resultados anteriores se quedan hasta que llegan los nuevos: la lista no parpadea al
    // escribir. Nunca los de otro hogar.
    placeholderData: (previous, previousQuery) => ((previousQuery?.queryKey[1] as { input?: { householdId?: string } } | undefined)?.input?.householdId === householdId ? previous : undefined),
    // Son datos del hogar que cambian: no se guardan entre búsquedas más de lo justo.
    staleTime: 0,
    gcTime: 60_000,
  });
  const asked = text.length >= SEARCH_MIN_LENGTH;
  // Sin red, la petición no ha salido: ni «sin resultados» ni los de antes son la respuesta.
  const isOffline = asked && result.fetchStatus === "paused";
  return { ...result, query, isOffline, isWaiting: asked && !isOffline && (text !== query || result.isFetching || result.isPlaceholderData) };
}
