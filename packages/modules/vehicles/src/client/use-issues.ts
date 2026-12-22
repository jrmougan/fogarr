import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Averías: primero las que siguen sin resolver (RF-VEH-18). */
export function useIssues(householdId: string, vehicleId: string, filters: { open?: boolean } = {}, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.issues.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una avería, con sus reparaciones. */
export function useIssue(householdId: string, vehicleId: string, issueId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.issues.get.queryOptions({ input: { householdId, vehicleId, issueId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateIssue() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.issues.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateIssue() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.issues.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveIssue() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.issues.remove.mutationOptions({ onSuccess: invalidate }));
}

export function useAddIssueAttachment() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.issues.addAttachment.mutationOptions({ onSuccess: invalidate }));
}
