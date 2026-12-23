import { useMutation } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Copia pautas de otra mascota, sin fechas (RF-MAS-35). */
export function useCopyCarePlans() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.carePlans.copy.mutationOptions({ onSuccess: invalidate }));
}

/** Vuelca varias vacunas de una cartilla en papel: todas o ninguna (RF-MAS-24). */
export function useCreateVaccinations() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.vaccinations.createMany.mutationOptions({ onSuccess: invalidate }));
}
