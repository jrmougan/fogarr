// Cambio OPTIMISTA de Gastos en la aplicación (RF-GAS-75 CA1; 05-clientes-y-api.md, apartado
// 6.4; docs/spec/02-gastos.md, apartado 6.6). Puro: sin React ni red.
//
// Lo que se ve de la cronología es lo último que dijo el servidor (guardado en la caché de
// consultas) MÁS las altas de gastos que siguen en la cola de escrituras (`@/core/outbox`),
// arriba y marcadas «Pendiente de enviar». No se copian datos: un alta que falla (`FAILED`) o
// se descarta deja de pintarse sola (la reversión). El saldo NO las suma: es siempre el último
// que devolvió el servidor (§6.6).
//
// Cuando el servidor confirma un alta, la cola llama a `onSent` ANTES de sacarla: el gasto
// devuelto entra en la cronología guardada (`insertConfirmedExpense`) para que no desaparezca
// entre que sale de la cola y llega la lectura siguiente.
import type { InfiniteData } from "@tanstack/react-query";
import type { Expense, ExpenseListOutput } from "@fogarr/module-expenses/domain/types";

/** El único procedimiento de Gastos que la aplicación encola (`offline: true` en el contrato). */
export const CREATE_EXPENSE_PROCEDURE = "expenses.expenses.create";

/** Lo que hace falta de una escritura de la cola (`OutboxEntry`). */
export interface QueuedWrite {
  id: string;
  householdId: string;
  procedure: string;
  input: unknown;
  status: "PENDING" | "SENDING" | "FAILED";
  attempts?: number;
  createdAt?: string;
}

/** Un alta todavía en la cola, como se pinta en la cronología. */
export interface PendingExpense {
  /** `id` de cliente del gasto (el que tendrá en el servidor). */
  id: string;
  /** Escritura de la cola que lo lleva. */
  entryId: string;
  description: string;
  amountCents: number;
  date: string | null;
  categoryId: string | null;
  paidByMemberId: string | null;
  /** Ya intentó salir y no pudo (sin red o servidor caído): espera a reintentarlo. */
  waiting: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function asPending(entry: QueuedWrite): PendingExpense | null {
  if (entry.procedure !== CREATE_EXPENSE_PROCEDURE || !isRecord(entry.input)) return null;
  const input = entry.input;
  const id = text(input["id"]);
  const description = text(input["description"]);
  const amountCents = input["amountCents"];
  if (!id || !description || typeof amountCents !== "number") return null;
  return {
    id,
    entryId: entry.id,
    description,
    amountCents,
    date: text(input["date"]),
    categoryId: text(input["categoryId"]),
    paidByMemberId: text(input["paidByMemberId"]),
    waiting: (entry.attempts ?? 0) > 0,
  };
}

/**
 * Altas del hogar que aún hay que pintar: las pendientes y las que se envían (no las fallidas),
 * la más reciente primero. `known`: gastos que el servidor ya devuelve (un alta confirmada que
 * aún no ha salido de la cola no se pinta dos veces).
 */
export function pendingExpensesFor(entries: readonly QueuedWrite[], householdId: string, known: ReadonlySet<string> = new Set()): PendingExpense[] {
  const pending: PendingExpense[] = [];
  for (const entry of entries) {
    if (entry.status === "FAILED" || entry.householdId !== householdId) continue;
    const expense = asPending(entry);
    if (expense && !known.has(expense.id)) pending.push(expense);
  }
  return pending.reverse();
}

/** Cuántas altas del hogar ha rechazado el servidor (se avisan y se ven en «Pendientes»). */
export function failedExpensesFor(entries: readonly QueuedWrite[], householdId: string): number {
  return entries.filter((entry) => entry.status === "FAILED" && entry.householdId === householdId && asPending(entry) !== null).length;
}

/** El gasto que devolvió el servidor al confirmar un alta de la cola, o `null` si no es eso. */
export function confirmedExpense(entry: Pick<QueuedWrite, "procedure">, result: unknown): Expense | null {
  if (entry.procedure !== CREATE_EXPENSE_PROCEDURE || !isRecord(result)) return null;
  if (typeof result["id"] !== "string" || typeof result["amountCents"] !== "number" || typeof result["date"] !== "string") return null;
  return result as unknown as Expense;
}

/** Claves de la entrada del listado que lo filtran: con alguna, el gasto podría no pertenecer a él. */
const FILTER_KEYS = ["q", "categoryIds", "tagIds", "paidByMemberId", "from", "to", "hasReceipt", "originModule", "cursor"];

/** ¿Es la cronología sin filtros (en la que todo gasto nuevo del hogar entra)? */
export function isUnfilteredListInput(input: unknown): boolean {
  return isRecord(input) && FILTER_KEYS.every((key) => input[key] === undefined);
}

/** Orden del servidor: fecha descendente y, a igualdad, el registrado después primero. */
function before(a: Pick<Expense, "date" | "createdAt">, b: Pick<Expense, "date" | "createdAt">): boolean {
  return a.date > b.date || (a.date === b.date && a.createdAt > b.createdAt);
}

function insertInPage(page: ExpenseListOutput, expense: Expense, isLastPage: boolean): ExpenseListOutput | null {
  const index = page.items.findIndex((item) => before(expense, item));
  // Más antiguo que todo lo de esta página: si hay más páginas, le corresponde otra.
  if (index === -1 && !isLastPage) return null;
  const items = [...page.items];
  items.splice(index === -1 ? items.length : index, 0, expense);
  return { ...page, items, summary: { count: page.summary.count + 1, totalCents: page.summary.totalCents + expense.amountCents } };
}

/**
 * La cronología guardada con un gasto recién confirmado, en su sitio (primera página o, si es
 * más antiguo, ninguna: lo traerá la lectura siguiente). Sirve para la consulta simple y para
 * la paginada. `null` si no hay nada que cambiar (ya estaba o no le toca esta página).
 */
export function insertConfirmedExpense<T extends ExpenseListOutput | InfiniteData<ExpenseListOutput, unknown>>(data: T, expense: Expense): T | null {
  if ("pages" in data) {
    if (data.pages.some((page) => page.items.some((item) => item.id === expense.id))) return null;
    const first = data.pages[0];
    if (!first) return null;
    const page = insertInPage(first, expense, data.pages.length === 1 && first.nextCursor === null);
    if (!page) return null;
    // El resumen cuenta todo el listado: va igual en cada página.
    const summary = page.summary;
    return { ...data, pages: [page, ...data.pages.slice(1).map((rest) => ({ ...rest, summary }))] } as T;
  }
  const list = data as ExpenseListOutput;
  if (list.items.some((item) => item.id === expense.id)) return null;
  // Una sola página (el widget pide los N últimos): si había más, lo que ya no cabe se queda fuera.
  const page = insertInPage(list, expense, list.nextCursor === null);
  if (!page) return null;
  return (list.nextCursor === null ? page : { ...page, items: page.items.slice(0, list.items.length) }) as T;
}
