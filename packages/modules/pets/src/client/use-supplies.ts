import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Suministros, el que antes se acaba primero; con `petId`, los suyos y los de todas (RF-MAS-91). */
export function useSupplies(householdId: string, options: { petId?: string; includeInactive?: boolean; enabled?: boolean } = {}) {
  const api = usePetsApi();
  const { petId, includeInactive, enabled } = options;
  return useInfiniteQuery(
    api.supplies.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...(petId ? { petId } : {}), ...(includeInactive ? { includeInactive: true } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(enabled === undefined ? {} : { enabled }),
    }),
  );
}

/** Un registro. */
export function useSupply(householdId: string, supplyId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.supplies.get.queryOptions({ input: { householdId, supplyId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateSupply() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.supplies.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateSupply() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.supplies.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveSupply() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.supplies.remove.mutationOptions({ onSuccess: invalidate }));
}

/** Compras de un suministro, la última primero (RF-MAS-92). */
export function useSupplyPurchases(householdId: string, supplyId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.supplyPurchases.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, supplyId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una compra, con su coste. */
export function useSupplyPurchase(householdId: string, purchaseId: string) {
  const api = usePetsApi();
  return useQuery(api.supplyPurchases.get.queryOptions({ input: { householdId, purchaseId } }));
}

export function useCreateSupplyPurchase() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.supplyPurchases.create.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveSupplyPurchase() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.supplyPurchases.remove.mutationOptions({ onSuccess: invalidate }));
}
