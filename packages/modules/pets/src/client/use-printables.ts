import { useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";

/** Cartilla para imprimir (RF-MAS-23). */
export function useHealthRecord(householdId: string, petId: string) {
  const api = usePetsApi();
  return useQuery(api.pets.healthRecord.queryOptions({ input: { householdId, petId } }));
}

/** Ficha para quien la cuida unos días (RF-MAS-122). */
export function useCareSheet(householdId: string, petId: string) {
  const api = usePetsApi();
  return useQuery(api.pets.careSheet.queryOptions({ input: { householdId, petId } }));
}
