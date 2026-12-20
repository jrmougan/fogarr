import { isPlainDate } from "@fogarr/core/lib/dates";
import type { ExpenseSearch } from "./types";

// Filtros del inicio de Gastos (RF-GAS-07) en los dos clientes: la web los guarda en la URL
// (`expenseSearchSchema`) y la aplicación en el estado de la pantalla, pero los dos los
// convierten con esta función en los MISMOS parámetros de `contract.expenses.expenses.list`.
// El filtrado lo hace siempre el servidor; aquí no se filtra nada.

/** Parámetros del listado que salen de un filtro (sin `householdId`, cursor ni límite). */
export interface ExpenseSearchFilters {
  q: string | undefined;
  categoryIds: string[] | undefined;
  tagIds: string[] | undefined;
  paidByMemberId: string | undefined;
  from: string | undefined;
  to: string | undefined;
  hasReceipt: boolean;
  originModule: string | undefined;
}

/** Convierte el filtro de la pantalla en los parámetros del listado. */
export function expenseFiltersFromSearch(search: ExpenseSearch): ExpenseSearchFilters {
  return {
    q: search.q,
    categoryIds: search.category ? [search.category] : undefined,
    tagIds: search.tag ? [search.tag] : undefined,
    paidByMemberId: search.payer,
    from: search.from,
    to: search.to,
    hasReceipt: search.receipt === "yes",
    originModule: search.origin,
  };
}

/** ¿Hay algún filtro puesto? */
export function isFilteredSearch(search: ExpenseSearch): boolean {
  return Object.values(search).some((value) => value !== undefined);
}

/**
 * Lo que se teclea en «Desde» o «Hasta» en la aplicación (sin selector de fecha nativo):
 * vacío quita el extremo; una fecha civil válida lo fija; cualquier otra cosa no se aplica
 * todavía (`invalid`), para no pedir al servidor un rango a medio teclear.
 */
export function searchDateInput(text: string): { value: string | undefined; invalid: boolean } {
  const trimmed = text.trim();
  if (trimmed === "") return { value: undefined, invalid: false };
  return isPlainDate(trimmed) ? { value: trimmed, invalid: false } : { value: undefined, invalid: true };
}
