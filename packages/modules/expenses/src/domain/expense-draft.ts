import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { latestExpenseDate } from "./policy";
import { firstForeignAssignment, type ExpenseSplitInput, type ItemizedLine } from "./receipt";
import { PURCHASE_MAX, purchaseFromDraft, type PurchaseDraft } from "./purchase";
import { proposedAmountFromScan } from "./receipt-draft";
import { isWithinBounds, type DateBounds } from "./recurring";
import { formatAmountInput, parseAmount, type SplitPreview } from "./split-draft";
import { MAX_AMOUNT_CENTS, type SplitErrorCode } from "./splits";
import type { ExpenseCreateInput, ExpenseUpdateInput, ReceiptScan } from "./types";

// Borrador de un gasto: lo que hay en el formulario de alta o de edición mientras se rellena
// (docs/spec/02-gastos.md, apartado 6.1). Puro: comprueba lo mismo que comprobará el servidor
// (RF-GAS-01 CA3, RF-GAS-02 CA3) y construye la entrada de la API. El servidor NUNCA se fía de
// esto: vuelve a validar. Lo usan la web y la aplicación (a través de `useExpenseDraft`).

/** Longitud máxima de la descripción (RF-GAS-01). */
export const DESCRIPTION_MAX = 200;
/** Longitud máxima de las notas (RF-GAS-01). */
export const NOTES_MAX = 2000;

export interface ExpenseDraftFields {
  description: string;
  /** Importe tal como se teclea («12,50»). */
  amountText: string;
  /** Fecha civil `YYYY-MM-DD`. */
  date: string;
  categoryId: string;
  paidByMemberId: string;
  notes: string;
  tagIds: readonly string[];
  /** Datos de la compra (RF-GAS-01 CA8). Sin ellos no se envían: una edición no toca los guardados. */
  purchase?: PurchaseDraft;
}

export type ExpenseDraftField = "description" | "amount" | "date" | "category" | "payer" | "notes" | "split";

/** Por qué no se puede guardar todavía, por campo (los mismos códigos que devolvería la API). */
export type ExpenseDraftProblems = Partial<Record<ExpenseDraftField, string>>;

export interface ExpenseDraftCheck {
  /** Céntimos del importe, o `null` si lo tecleado no es un importe válido. */
  amountCents: number | null;
  problems: ExpenseDraftProblems;
  valid: boolean;
}

/** Texto del importe → céntimos, solo si es mayor que cero y no pasa del máximo (RF-GAS-01). */
export function amountFromText(text: string): number | null {
  if (text.trim() === "") return null;
  const cents = parseAmount(text);
  return cents !== null && cents > 0 && cents <= MAX_AMOUNT_CENTS ? cents : null;
}

export interface ExpenseDraftCheckOptions {
  /** «Hoy» en la zona del hogar. */
  today: PlainDate;
  /**
   * Vista previa del reparto (`previewSplit`), o `null` si el reparto no se envía (hogar
   * personal o edición sin tocar el reparto).
   */
  split: SplitPreview | null;
  /** Desglose del ticket, si lo hay: sus asignados deben participar (RF-GAS-26 CA4). */
  lines?: readonly ItemizedLine[] | undefined;
  /**
   * Quienes participan cuando el reparto NO se envía (los del gasto guardado). Si se envía,
   * cuentan los de `split`.
   */
  participantIds?: readonly string[] | null | undefined;
  /**
   * Fechas admitidas, si no son las de un gasto: la primera fecha de una serie que sustituye a
   * otra (RF-GAS-51 CA12, `recreateStartBounds`). Fuera de ellas, `INVALID_START_DATE`.
   */
  dateBounds?: DateBounds | undefined;
}

/**
 * Comprueba el borrador. Un campo vacío al empezar ya cuenta como problema: el botón de
 * guardar se desactiva, y la pantalla decide cuándo enseñarlo. Una línea del ticket asignada
 * a quien no participa es `RECEIPT_ASSIGNEE_INVALID` en el reparto, con o sin importe, igual
 * que la rechazaría el servidor (`assertAssigneesParticipate`).
 */
export function checkExpenseDraft(fields: ExpenseDraftFields, options: ExpenseDraftCheckOptions): ExpenseDraftCheck {
  const problems: ExpenseDraftProblems = {};
  const description = fields.description.trim();
  if (description.length === 0 || description.length > DESCRIPTION_MAX) problems.description = "INVALID_DESCRIPTION";
  const amountCents = amountFromText(fields.amountText);
  if (amountCents === null) problems.amount = "INVALID_AMOUNT";
  if (options.dateBounds) {
    if (!isWithinBounds(fields.date, options.dateBounds)) problems.date = "INVALID_START_DATE";
  } else if (!isPlainDate(fields.date) || fields.date > latestExpenseDate(options.today)) problems.date = "INVALID_DATE";
  if (fields.categoryId === "") problems.category = "INVALID_CATEGORY";
  if (fields.paidByMemberId === "") problems.payer = "INVALID_PAYER";
  if (fields.notes.trim().length > NOTES_MAX) problems.notes = "INVALID_NOTES";
  if (options.split) {
    const splitProblem: SplitErrorCode | null = options.split.input === null ? "SPLIT_INVALID" : options.split.error;
    // Sin importe no hay partes: el problema es el importe, no el reparto.
    if (splitProblem && amountCents !== null) problems.split = splitProblem;
  }
  const participants = options.split?.input ? options.split.input.participants.map((participant) => participant.memberId) : options.split ? null : options.participantIds;
  if (options.lines && participants && firstForeignAssignment(options.lines, participants) !== null) problems.split = "RECEIPT_ASSIGNEE_INVALID";
  return { amountCents, problems, valid: Object.keys(problems).length === 0 };
}

/** Copia mutable del reparto, tal como lo pide la API. */
function splitBody(split: ExpenseSplitInput) {
  return { strategy: split.strategy, participants: split.participants.map((participant) => ({ ...participant })) };
}

function common(fields: ExpenseDraftFields, amountCents: number) {
  return {
    description: fields.description.trim(),
    amountCents,
    date: fields.date,
    categoryId: fields.categoryId,
    paidByMemberId: fields.paidByMemberId,
    notes: fields.notes.trim() || null,
    tagIds: [...fields.tagIds],
    ...(fields.purchase ? { purchase: purchaseFromDraft(fields.purchase) } : {}),
  };
}

/**
 * Entrada del alta (sin `householdId`) con el `id` de cliente (RF-GAS-01 CA6): reenviarla
 * devuelve el mismo gasto. Sin `split`, el servidor aplica el reparto predeterminado.
 */
export function expenseCreateInput(fields: ExpenseDraftFields, options: { id: string; amountCents: number; split: ExpenseSplitInput | null }): ExpenseCreateInput {
  return { id: options.id, ...common(fields, options.amountCents), ...(options.split ? { split: splitBody(options.split) } : {}) };
}

/**
 * Entrada de la edición (sin `householdId` ni `expenseId`). `expectedUpdatedAt` es el
 * `updatedAt` con el que se abrió el formulario: si otra persona lo cambió mientras tanto, el
 * servidor responde 409 `EXPENSE_CONFLICT` (RF-GAS-04 CA5). Sin `split` (no se tocó), el
 * servidor reaplica la estrategia guardada si cambia el importe (RF-GAS-17).
 */
export function expenseUpdateInput(
  fields: ExpenseDraftFields,
  options: { amountCents: number; split: ExpenseSplitInput | null; expectedUpdatedAt: string },
): ExpenseUpdateInput {
  return { ...common(fields, options.amountCents), expectedUpdatedAt: options.expectedUpdatedAt, ...(options.split ? { split: splitBody(options.split) } : {}) };
}

/** Lo que cambia en el borrador al pulsar «Usar estos datos» sobre una lectura del ticket. */
export interface ScanFieldsChange {
  fields: ExpenseDraftFields;
  /** ¿Sigue el importe a la suma de líneas a partir de ahora? (`proposedAmountFromScan`). */
  followLines: boolean;
  /** `true` si la categoría la ha puesto la lectura: lleva la insignia «Auto» (RF-GAS-24 CA2). */
  autoCategory: boolean;
}

/**
 * «Usar estos datos» (RF-GAS-24 CA2): importe propuesto (RF-GAS-25 CA2), fecha leída,
 * categoría sugerida si es del hogar y, solo si estaban vacíos, la descripción y el comercio con el
 * nombre de la tienda. Lo que la lectura no trae se queda como estaba. Las líneas y la imagen las pone
 * cada pantalla (son de `useReceiptReview` y del ticket).
 */
export function fieldsFromScan(
  fields: ExpenseDraftFields,
  scan: Pick<ReceiptScan, "totalCents" | "linesTotalCents" | "lines" | "date" | "suggestedCategoryId" | "store">,
  options: { categoryIds: readonly string[]; decimalSeparator?: string },
): ScanFieldsChange {
  const proposed = proposedAmountFromScan(scan);
  const autoCategory = scan.suggestedCategoryId !== null && options.categoryIds.includes(scan.suggestedCategoryId);
  return {
    fields: {
      ...fields,
      ...(proposed.amountCents !== null ? { amountText: formatAmountInput(proposed.amountCents, options.decimalSeparator) } : {}),
      ...(scan.date && isPlainDate(scan.date) ? { date: scan.date } : {}),
      ...(autoCategory && scan.suggestedCategoryId ? { categoryId: scan.suggestedCategoryId } : {}),
      ...(fields.description.trim() === "" && scan.store ? { description: scan.store.slice(0, DESCRIPTION_MAX) } : {}),
      ...(fields.purchase?.merchantName.trim() === "" && scan.store ? { purchase: { ...fields.purchase, merchantName: scan.store.slice(0, PURCHASE_MAX.merchantName) } } : {}),
    },
    followLines: proposed.followLines,
    autoCategory,
  };
}
