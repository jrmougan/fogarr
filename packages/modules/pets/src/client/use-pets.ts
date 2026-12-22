import { useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Mascotas del hogar: las de casa o, con `FORMER`, las que ya no están. Hook sin interfaz, común a los dos clientes. */
export function usePets(householdId: string, options: { scope?: "CURRENT" | "FORMER" | "ALL"; enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.pets.list.queryOptions({ input: { householdId, limit: 100, ...(options.scope ? { scope: options.scope } : {}) }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** Ficha de una mascota. */
export function usePet(householdId: string, petId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.pets.get.queryOptions({ input: { householdId, petId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** Lo gastado en una mascota (RF-MAS-113). */
export function usePetCosts(householdId: string, petId: string, range: { from?: string; to?: string } = {}, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.pets.costs.queryOptions({ input: { householdId, petId, ...range }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** Pantalla que muestra un registro del que solo se conoce la referencia. */
export function useLocatePetEntity(householdId: string, entityType: string, entityId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.entities.locate.queryOptions({ input: { householdId, entityType, entityId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreatePet() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.pets.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdatePet() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.pets.update.mutationOptions({ onSuccess: invalidate }));
}

export function useSetPetStatus() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.pets.setStatus.mutationOptions({ onSuccess: invalidate }));
}
