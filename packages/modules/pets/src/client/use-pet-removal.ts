import { useMutation } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Borrado definitivo de una mascota con todo lo suyo (RF-MAS-09). */
export function useRemovePet() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.pets.remove.mutationOptions({ onSuccess: invalidate }));
}
