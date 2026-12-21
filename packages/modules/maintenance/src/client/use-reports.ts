import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { CostReportInput } from "../domain/types";
import { useMaintenanceApi } from "./api";

/** Informe de costes (RF-MAN-42). */
export function useCostReport(householdId: string, input: CostReportInput, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.reports.costs.queryOptions({ input: { householdId, ...input }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** Lo hecho con un contacto de la agenda (RF-MAN-44). */
export function useContactHistory(householdId: string, contactId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useInfiniteQuery(
    api.contacts.history.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, contactId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}
