import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { sortByOrder, type Orderable } from "./ordering";

// Tareas con fecha en la vista (docs/spec/03-listas.md, RF-LIS-23 CA4). Puro: «hoy» es el de la zona
// del hogar y lo pone quien llama.

/** Cómo se enseña una fecha. */
export type DueState = "overdue" | "today" | "tomorrow" | "later";

export function dueState(dueDate: PlainDate, today: PlainDate): DueState {
  if (dueDate < today) return "overdue";
  if (dueDate === today) return "today";
  return dueDate === addToPlainDate(today, { days: 1 }) ? "tomorrow" : "later";
}

type Dated = Orderable & { isChecked: boolean; dueDate?: string | null | undefined };

/**
 * Orden «por fecha»: primero lo pendiente, de la fecha más antigua (lo vencido) a la más lejana, y al
 * final lo que no tiene fecha; después lo marcado, igual. A igualdad de fecha, el orden de la lista.
 */
export function sortByDueDate<T extends Dated>(items: readonly T[]): T[] {
  // La ordenación es estable: lo que empata se queda como en la lista.
  return sortByOrder(items).sort((a, b) => {
    if (a.isChecked !== b.isChecked) return a.isChecked ? 1 : -1;
    const [first, second] = [a.dueDate ?? null, b.dueDate ?? null];
    if (first === second) return 0;
    if (first === null) return 1;
    if (second === null) return -1;
    return first < second ? -1 : 1;
  });
}
