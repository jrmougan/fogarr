import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** De qué son los servicios que se piden: de una mascota o los pagos de una póliza. */
export type ServiceFilter = { petId: string } | { policyId: string };

/** Servicios y otros gastos, el último primero (RF-MAS-112). */
export function useServiceRecords(householdId: string, filter: ServiceFilter, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.serviceRecords.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filter, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un servicio, con su coste. */
export function useServiceRecord(householdId: string, serviceRecordId: string) {
  const api = usePetsApi();
  return useQuery(api.serviceRecords.get.queryOptions({ input: { householdId, serviceRecordId } }));
}

export function useCreateServiceRecord() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.serviceRecords.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateServiceRecord() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.serviceRecords.update.mutationOptions({ onSuccess: invalidate }));
}

/** Cancela una reserva que aún no ha empezado. */
export function useCancelServiceRecord() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.serviceRecords.cancel.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveServiceRecord() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.serviceRecords.remove.mutationOptions({ onSuccess: invalidate }));
}
