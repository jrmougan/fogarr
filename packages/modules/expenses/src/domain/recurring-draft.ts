import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { ExpenseDraftFields } from "./expense-draft";
import type { ExpenseSplitInput } from "./receipt";
import { EXPENSE_RECURRING_UNITS, MAX_RECURRENCE_EVERY, recreateStartBounds, resumeDate, type DateBounds, type ExpenseRecurringUnit } from "./recurring";
import { draftFromSplits, formatAmountInput, type SplitDraft } from "./split-draft";
import type { RecurringRecreateInput, RecurringSeries, RecurringUpdateInput } from "./types";

// «Terminar y crear otra igual» (docs/spec/02-gastos.md, RF-GAS-51 CA12, decisión D9): el
// borrador de la serie nueva, precargado con la que termina. Puro: la pantalla lo pinta en el
// formulario de alta, el usuario corrige y el servidor termina una y crea la otra en una sola
// transacción (`expenses.recurring.recreate`). El servidor NUNCA se fía de esto: vuelve a
// validar contenido, reparto y primera fecha. Editar una serie (RF-GAS-52) parte del mismo
// borrador, con la regla y la fecha de fin en lugar de la primera fecha.

/** Lo que la pantalla sabe del hogar para precargar el borrador. */
export interface RecreateDraftContext {
  /** «Hoy» en la zona del hogar. */
  today: PlainDate;
  /** Miembros activos, en orden canónico: solo ellos pueden pagar o participar en la nueva. */
  activeMemberIds: readonly string[];
  /** Quien abre el formulario: paga si el pagador de la serie ya no es miembro. */
  selfMemberId: string;
  /** Categorías del hogar; si la de la serie ya no está, se usa `fallbackCategoryId`. */
  categoryIds: readonly string[];
  fallbackCategoryId: string;
  /** Etiquetas del hogar: las de la serie que ya no existen no se arrastran. */
  tagIds: readonly string[];
  decimalSeparator?: string;
}

export interface RecreateDraft {
  /** Campos del formulario; `date` es la primera fecha de la serie nueva. */
  fields: ExpenseDraftFields;
  /**
   * Reparto de partida. `null` = «todos»: la serie no tenía lista y la nueva tampoco la lleva
   * si no se toca (cada ocurrencia se reparte entre los vigentes, CA6).
   */
  split: SplitDraft | null;
  unit: ExpenseRecurringUnit;
  every: number;
  /** Primeras fechas admitidas (`recreateStartBounds`). */
  bounds: DateBounds;
  /** Participantes de la serie que ya no son miembros activos: se han quitado del reparto. */
  removedMemberIds: string[];
  /** El pagador de la serie ya no es miembro: se propone a quien abre el formulario. */
  payerReplaced: boolean;
}

/**
 * Precarga la serie nueva con la que termina: descripción, importe, categoría, pagador,
 * reparto, etiquetas, notas y regla, y como primera fecha la próxima pendiente
 * (`nextRunDate`), que es la primera que la serie antigua NO ha creado: así no se duplica
 * ninguna ocurrencia. De una serie en pausa, la primera de hoy en adelante: lo que tocó durante la
 * pausa no se recupera (RF-GAS-52 CA1); hoy, si su fecha de fin ya no deja ninguna. Quien ya no es miembro no se precarga (ni como pagador ni en el
 * reparto): lo dicen `payerReplaced` y `removedMemberIds`.
 */
export function recreateDraft(series: RecurringSeries, context: RecreateDraftContext): RecreateDraft {
  const active = new Set(context.activeMemberIds);
  const payerReplaced = !active.has(series.paidByMemberId);
  const removedMemberIds = series.allParticipants ? [] : series.splits.filter((split) => !active.has(split.memberId)).map((split) => split.memberId);
  const kept = series.splits
    .filter((split) => active.has(split.memberId))
    .map((split) => ({ memberId: split.memberId, amountCents: split.amountCents ?? 0, inputValue: split.inputValue }));
  // `CUSTOM` precarga las partes al céntimo (una serie no recalcula, RF-GAS-51 CA5); `PERCENT`
  // y `SHARES`, lo tecleado.
  const split = series.allParticipants ? null : draftFromSplits(series.splitStrategy, kept, context.decimalSeparator);
  // Una periodicidad que esta versión no conoce se propone mensual: el usuario la ve y la cambia.
  const unit: ExpenseRecurringUnit = EXPENSE_RECURRING_UNITS.find((known) => known === series.unit) ?? "MONTH";
  const date = series.status === "PAUSED" ? (resumeDate({ ...series, unit }, context.today) ?? context.today) : series.nextRunDate;
  return {
    fields: {
      description: series.description,
      amountText: formatAmountInput(series.amountCents, context.decimalSeparator),
      date,
      categoryId: context.categoryIds.includes(series.categoryId) ? series.categoryId : context.fallbackCategoryId,
      paidByMemberId: payerReplaced ? context.selfMemberId : series.paidByMemberId,
      notes: series.notes ?? "",
      tagIds: series.tagIds.filter((id) => context.tagIds.includes(id)),
    },
    split,
    unit,
    every: series.every,
    bounds: recreateStartBounds(series.nextRunDate, context.today, date),
    removedMemberIds,
    payerReplaced,
  };
}

/** Contenido y regla, comunes a sustituir y a editar una serie. */
function seriesBody(fields: ExpenseDraftFields, options: { amountCents: number; split: ExpenseSplitInput | null; unit: ExpenseRecurringUnit; every: number }) {
  return {
    description: fields.description.trim(),
    amountCents: options.amountCents,
    categoryId: fields.categoryId,
    paidByMemberId: fields.paidByMemberId,
    notes: fields.notes.trim() || null,
    tagIds: [...fields.tagIds],
    unit: options.unit,
    every: options.every,
    ...(options.split ? { split: { strategy: options.split.strategy, participants: options.split.participants.map((participant) => ({ ...participant })) } } : {}),
  };
}

/**
 * Entrada de `expenses.recurring.recreate` (sin `householdId` ni `seriesId`). Sin `split`, la
 * serie nueva reparte entre los participantes por defecto vigentes en cada fecha (CA6).
 */
export function recurringRecreateInput(
  fields: ExpenseDraftFields,
  options: { amountCents: number; split: ExpenseSplitInput | null; unit: ExpenseRecurringUnit; every: number },
): RecurringRecreateInput {
  return { ...seriesBody(fields, options), startDate: fields.date };
}

/** La regla de una serie mientras se edita, tal como se teclea (RF-GAS-52). */
export interface RecurrenceDraft {
  everyText: string;
  /** Última fecha en la que puede haber gasto; vacía = no acaba. */
  endDate: string;
}

export interface RecurrenceDraftCheck {
  /** «Cada N», o `null` si no es un entero de 1 a 99. */
  every: number | null;
  /** Los mismos códigos que devolvería la API. */
  problems: { every?: "INVALID_RECURRENCE"; endDate?: "INVALID_END_DATE" };
  valid: boolean;
}

/** Comprueba la regla tecleada: la fecha de fin no puede ser anterior a la próxima de la serie. */
export function checkRecurrenceDraft(draft: RecurrenceDraft, nextRunDate: string): RecurrenceDraftCheck {
  const text = draft.everyText.trim();
  const number = /^\d{1,2}$/.test(text) ? Number(text) : 0;
  const every = number >= 1 && number <= MAX_RECURRENCE_EVERY ? number : null;
  const problems: RecurrenceDraftCheck["problems"] = {};
  if (every === null) problems.every = "INVALID_RECURRENCE";
  if (draft.endDate !== "" && (!isPlainDate(draft.endDate) || draft.endDate < nextRunDate)) problems.endDate = "INVALID_END_DATE";
  return { every, problems, valid: Object.keys(problems).length === 0 };
}

/**
 * Entrada de `expenses.recurring.update` (sin `householdId` ni `seriesId`). La próxima fecha no
 * se envía: editar no la mueve. `expectedUpdatedAt` es la versión con la que se abrió el
 * formulario: si la serie ha cambiado, el servidor responde 409 `SERIES_CONFLICT`.
 */
export function recurringUpdateInput(
  fields: ExpenseDraftFields,
  options: { amountCents: number; split: ExpenseSplitInput | null; unit: ExpenseRecurringUnit; every: number; endDate: string; expectedUpdatedAt: string },
): RecurringUpdateInput {
  return { ...seriesBody(fields, options), endDate: options.endDate || null, expectedUpdatedAt: options.expectedUpdatedAt };
}
