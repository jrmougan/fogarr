import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HouseholdExport } from "../contract/schemas";
import { useCoreApi } from "./use-api-slice";

/** Cada cuánto se vuelve a pedir el estado de una exportación que se está preparando. */
export const HOUSEHOLD_EXPORT_POLL_MS = 3_000;

/** `true` mientras el servidor la prepara. Un estado que este cliente no conoce no cuenta. */
export function isExportInProgress(current: Pick<HouseholdExport, "status"> | null | undefined): boolean {
  return current?.status === "PENDING" || current?.status === "RUNNING";
}

/** Intervalo del sondeo: solo mientras se prepara; después, ninguno. */
export function exportPollInterval(current: Pick<HouseholdExport, "status"> | null | undefined): number | false {
  return isExportInProgress(current) ? HOUSEHOLD_EXPORT_POLL_MS : false;
}

/**
 * Ruta de la API (sin el prefijo `/api/v1`) que descarga el ZIP
 * (`contract.core.exports.download`). En la web es directamente el `href` de un enlace: la
 * cookie de sesión viaja sola y el servidor comprueba quién la pidió.
 */
export function householdExportPath(householdId: string, exportId: string): string {
  return `/households/${encodeURIComponent(householdId)}/exports/${encodeURIComponent(exportId)}/download`;
}

/** La última exportación pedida del hogar, o `null` (`contract.core.exports.getCurrent`, revisión 27). */
export function useHouseholdExport(householdId: string) {
  const api = useCoreApi();
  return useQuery(
    api.exports.getCurrent.queryOptions({
      input: { householdId },
      staleTime: 0,
      refetchInterval: (query) => exportPollInterval(query.state.data?.export),
    }),
  );
}

/**
 * Pide una exportación (`contract.core.exports.create`). El estado se relee también si
 * falla: con 409 `EXPORT_IN_PROGRESS` hay otra en preparación que esta pantalla no conocía.
 */
export function useRequestHouseholdExport() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.exports.create.mutationOptions({ onSettled: () => queryClient.invalidateQueries({ queryKey: api.exports.key() }) }));
}
