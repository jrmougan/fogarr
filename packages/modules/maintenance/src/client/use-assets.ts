import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import type { AssetListInput } from "../domain/types";
import { useMaintenanceApi } from "./api";
import { useInvalidateMaintenance } from "./use-invalidate";

/** Inventario con filtros, paginado por cursor (RF-MAN-08). */
export function useAssets(householdId: string, filters: AssetListInput = {}, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useInfiniteQuery(
    api.assets.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** La ficha de un elemento (RF-MAN-06). */
export function useAsset(householdId: string, assetId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.assets.get.queryOptions({ input: { householdId, assetId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** Historial de un elemento, de lo último a lo más antiguo (RF-MAN-40). */
export function useAssetHistory(householdId: string, assetId: string, filters: { limit?: number } = {}, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useInfiniteQuery(
    api.assets.history.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, assetId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una garantía (la usa la redirección `/maintenance/go/warranty/…`). */
export function useWarranty(householdId: string, warrantyId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.warranties.get.queryOptions({ input: { householdId, warrantyId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateAsset() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.assets.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateAsset() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.assets.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRetireAsset() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.assets.retire.mutationOptions({ onSuccess: invalidate }));
}

export function useReplaceAsset() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.assets.replace.mutationOptions({ onSuccess: invalidate }));
}

export function useDuplicateAsset() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.assets.duplicate.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveAsset() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.assets.remove.mutationOptions({ onSuccess: invalidate }));
}

export function useCreateWarranty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.warranties.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateWarranty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.warranties.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveWarranty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.warranties.remove.mutationOptions({ onSuccess: invalidate }));
}
