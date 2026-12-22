import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { TaxPaymentDetail } from "../contract/schemas";
import type { CostOptions, CreateTaxPaymentInput, UpdateTaxPaymentInput } from "../domain/types";
import { centsText, parseCents, parseInteger } from "./number-text";
import { changedFields, costInput, isAmountText } from "./use-service-record-form";

// Formulario del impuesto de circulación de un año (RF-VEH-25) sin interfaz, común a la web y la aplicación.

export interface TaxDraft {
  year: string;
  /** Pendiente, lo que se espera pagar (puede ir vacío); pagado, lo que se pagó. */
  amount: string;
  /** Fin del periodo voluntario. */
  dueDate: string;
  isPaid: boolean;
  /** Solo cuenta si está pagado. */
  paidOn: string;
  municipality: string;
  notes: string;
}

export const newTaxDraft = (today: PlainDate): TaxDraft => ({ year: today.slice(0, 4), amount: "", dueDate: "", isPaid: false, paidOn: today, municipality: "", notes: "" });

export const taxToDraft = (tax: TaxPaymentDetail, decimal = ","): TaxDraft => ({
  year: String(tax.year),
  amount: centsText(tax.amountCents, decimal),
  dueDate: tax.dueDate ?? "",
  isPaid: tax.paidOn !== null,
  paidOn: tax.paidOn ?? "",
  municipality: tax.municipality ?? "",
  notes: tax.notes ?? "",
});

const parseYear = (text: string): number | null => parseInteger(text, 1950, 2199);
export type TaxProblem = "year" | "amount" | "dueDate" | "paidOn";

export function taxProblem(draft: TaxDraft, today: PlainDate): TaxProblem | null {
  if (parseYear(draft.year) === null) return "year";
  if (draft.isPaid ? parseCents(draft.amount) === null : !isAmountText(draft.amount)) return "amount";
  if (draft.dueDate !== "" && !isPlainDate(draft.dueDate)) return "dueDate";
  return draft.isPaid && (!isPlainDate(draft.paidOn) || draft.paidOn > today) ? "paidOn" : null;
}

const fields = (draft: TaxDraft) => ({
  year: parseYear(draft.year) ?? 0,
  dueDate: draft.dueDate || null,
  municipality: draft.municipality.trim() || null,
  notes: draft.notes.trim() || null,
  ...(draft.isPaid ? { paidOn: draft.paidOn } : {}),
});

/** Solo hay coste cuando está pagado. */
export const taxCreateInput = (draft: TaxDraft, cost?: CostOptions): CreateTaxPaymentInput => ({ ...fields(draft), ...costInput(draft.amount, draft.isPaid ? cost : undefined) });

/** Solo lo que cambia. */
export const taxUpdateInput = (draft: TaxDraft, tax: TaxPaymentDetail, cost?: CostOptions): UpdateTaxPaymentInput => ({
  ...changedFields(fields(draft), fields(taxToDraft(tax))),
  ...costInput(draft.amount, draft.isPaid ? cost : undefined, tax.amountCents),
});

/** Con `tax`, edita: pagar y volver a pendiente son acciones aparte. */
export function useTaxForm({ today, tax, decimal }: { today: PlainDate; tax?: TaxPaymentDetail | undefined; decimal?: string | undefined }) {
  const [draft, setDraft] = useState(() => (tax ? taxToDraft(tax, decimal) : newTaxDraft(today)));
  return {
    draft,
    set: (patch: Partial<TaxDraft>) => setDraft((current) => ({ ...current, ...patch })),
    problem: taxProblem(draft, today),
  };
}
