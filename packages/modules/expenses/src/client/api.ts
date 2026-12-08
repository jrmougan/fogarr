import { useApiSlice } from "@fogarr/core/client";
import type { expensesContract } from "../contract/index";

/** Rebanada del cliente de la API tipada con el contrato de este módulo. */
export const useExpensesApi = () => useApiSlice<typeof expensesContract>("expenses");
