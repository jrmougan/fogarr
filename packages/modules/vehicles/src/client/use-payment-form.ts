import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { CostOptions } from "../domain/types";
import { centsText, parseCents } from "./number-text";

// «Marcar como pagado» un impuesto o una multa (RF-VEH-25 b y RF-VEH-27 c) sin interfaz.

export interface PaymentDraft {
  paidOn: string;
  amount: string;
}
export type PaymentProblem = "paidOn" | "amount";

/** `since`: antes de ese día no se pudo pagar. */
export function paymentProblem({ paidOn, amount }: PaymentDraft, today: PlainDate, since = ""): PaymentProblem | null {
  if (!isPlainDate(paidOn) || paidOn > today || paidOn < since) return "paidOn";
  return parseCents(amount) === null ? "amount" : null;
}

export interface PaymentInput {
  paidOn: string;
  amountCents: number;
  cost?: CostOptions;
}
/** `null` si el importe no se entiende. */
export function paymentInput({ paidOn, amount }: PaymentDraft, cost?: CostOptions): PaymentInput | null {
  const amountCents = parseCents(amount);
  return amountCents === null ? null : { paidOn, amountCents, ...(cost ? { cost } : {}) };
}

/** `propose`: el importe para ese día; sigue a la fecha hasta que se escribe otro. */
export function usePaymentForm({ today, since, propose, decimal = "," }: { today: PlainDate; since?: string | undefined; propose(day: PlainDate): number | null; decimal?: string | undefined }) {
  const [paidOn, setPaidOn] = useState<string>(today);
  const [typed, setTyped] = useState<string | null>(null);
  const draft: PaymentDraft = { paidOn, amount: typed ?? centsText(propose(isPlainDate(paidOn) ? paidOn : today), decimal) };
  return {
    draft,
    set: (patch: Partial<PaymentDraft>) => {
      if (patch.paidOn !== undefined) setPaidOn(patch.paidOn);
      if (patch.amount !== undefined) setTyped(patch.amount);
    },
    /** El importe que se ve es el propuesto. */
    isProposed: typed === null && draft.amount !== "",
    problem: paymentProblem(draft, today, since),
  };
}
