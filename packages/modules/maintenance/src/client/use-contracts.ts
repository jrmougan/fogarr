import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import type { ContractListInput } from "../domain/types";
import { useMaintenanceApi } from "./api";
import { useInvalidateMaintenance } from "./use-invalidate";

/** Contratos por próxima renovación (RF-MAN-46); sin filtro de estado, los activos. */
export function useContracts(householdId: string, filters: ContractListInput = {}, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useInfiniteQuery(
    api.contracts.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un contrato, con sus últimos recibos y su coste por año. */
export function useContract(householdId: string, contractId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.contracts.get.queryOptions({ input: { householdId, contractId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateContract() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.contracts.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateContract() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.contracts.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRenewContract() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.contracts.renew.mutationOptions({ onSuccess: invalidate }));
}

export function useEndContract() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.contracts.end.mutationOptions({ onSuccess: invalidate }));
}

export function useReopenContract() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.contracts.reopen.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveContract() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.contracts.remove.mutationOptions({ onSuccess: invalidate }));
}

/** Recibos de un contrato (RF-MAN-47). */
export function useBills(householdId: string, contractId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useInfiniteQuery(
    api.bills.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, contractId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un recibo, con su contrato y su coste. */
export function useBill(householdId: string, billId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.bills.get.queryOptions({ input: { householdId, billId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateBill() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.bills.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateBill() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.bills.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveBill() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.bills.remove.mutationOptions({ onSuccess: invalidate }));
}
