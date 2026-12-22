import { useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Garaje: por urgencia y nombre; con `archived`, los archivados (RF-VEH-03 y RF-VEH-04). */
export function useVehicles(householdId: string, filters: { archived?: boolean; mine?: boolean } = {}, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.vehicles.list.queryOptions({ input: { householdId, ...filters }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** La ficha, con conductores, vencimientos, planes y últimos registros. */
export function useVehicle(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.vehicles.get.queryOptions({ input: { householdId, vehicleId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** Lo vencido y lo próximo del hogar, y el vehículo que se propone al repostar (RF-VEH-37). */
export function useVehiclesOverview(householdId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.overview.get.queryOptions({ input: { householdId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateVehicle() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.vehicles.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateVehicle() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.vehicles.update.mutationOptions({ onSuccess: invalidate }));
}

export function useArchiveVehicle() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.vehicles.archive.mutationOptions({ onSuccess: invalidate }));
}

export function useRestoreVehicle() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.vehicles.restore.mutationOptions({ onSuccess: invalidate }));
}

/** Borrado definitivo; pide el nombre (RF-VEH-05). */
export function useRemoveVehicle() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.vehicles.remove.mutationOptions({ onSuccess: invalidate }));
}

/** Conductores habituales y cuál es el principal (RF-VEH-32). */
export function useReplaceDrivers() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.drivers.replace.mutationOptions({ onSuccess: invalidate }));
}
