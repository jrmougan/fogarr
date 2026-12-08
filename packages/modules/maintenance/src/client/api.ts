import { useApiSlice } from "@fogarr/core/client";
import type { maintenanceContract } from "../contract/index";

/** Rebanada del cliente de la API tipada con el contrato de este módulo. */
export const useMaintenanceApi = () => useApiSlice<typeof maintenanceContract>("maintenance");
