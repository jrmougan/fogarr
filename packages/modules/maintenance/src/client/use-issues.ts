import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import type { IssueListInput } from "../domain/types";
import { useMaintenanceApi } from "./api";
import { useInvalidateMaintenance } from "./use-invalidate";

/** Incidencias (RF-MAN-34); sin filtro de estado, las que siguen sin resolver. */
export function useIssues(householdId: string, filters: IssueListInput = {}, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useInfiniteQuery(
    api.issues.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una incidencia, con sus comentarios y sus trabajos. */
export function useIssue(householdId: string, issueId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.issues.get.queryOptions({ input: { householdId, issueId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** Envía `id` (`createId`) y, si se reintenta, la misma `Idempotency-Key`: es la que admite la cola de la aplicación. */
export function useCreateIssue() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.issues.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateIssue() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.issues.update.mutationOptions({ onSuccess: invalidate }));
}

export function useSetIssueStatus() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.issues.setStatus.mutationOptions({ onSuccess: invalidate }));
}

export function useResolveIssue() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.issues.resolve.mutationOptions({ onSuccess: invalidate }));
}

export function useAddIssueComment() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.issues.addComment.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveIssue() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.issues.remove.mutationOptions({ onSuccess: invalidate }));
}
