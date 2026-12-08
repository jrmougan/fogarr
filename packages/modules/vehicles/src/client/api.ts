import { useApiSlice } from "@fogarr/core/client";
import type { vehiclesContract } from "../contract/index";

/** Rebanada del cliente de la API tipada con el contrato de este módulo. */
export const useVehiclesApi = () => useApiSlice<typeof vehiclesContract>("vehicles");
