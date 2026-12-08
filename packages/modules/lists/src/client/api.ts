import { useApiSlice } from "@fogarr/core/client";
import type { listsContract } from "../contract/index";

/** Rebanada del cliente de la API tipada con el contrato de este módulo. */
export const useListsApi = () => useApiSlice<typeof listsContract>("lists");
