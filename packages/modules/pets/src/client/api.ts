import { useApiSlice } from "@fogarr/core/client";
import type { petsContract } from "../contract/index";

/** Rebanada del cliente de la API tipada con el contrato de este módulo. */
export const usePetsApi = () => useApiSlice<typeof petsContract>("pets");
