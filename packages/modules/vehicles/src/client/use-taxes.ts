import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Impuesto de circulación, el año más reciente primero (RF-VEH-25). */
export function useTaxPayments(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.taxPayments.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** El impuesto de un año, con su coste. */
export function useTaxPayment(householdId: string, vehicleId: string, taxPaymentId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.taxPayments.get.queryOptions({ input: { householdId, vehicleId, taxPaymentId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateTaxPayment() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.taxPayments.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateTaxPayment() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.taxPayments.update.mutationOptions({ onSuccess: invalidate }));
}

export function usePayTax() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.taxPayments.pay.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveTaxPayment() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.taxPayments.remove.mutationOptions({ onSuccess: invalidate }));
}
