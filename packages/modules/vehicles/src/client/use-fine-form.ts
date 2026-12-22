import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { FineDetail } from "../contract/schemas";
import { suggestReducedFine } from "../domain/fines";
import type { CostOptions, CreateFineInput, UpdateFineInput } from "../domain/types";
import { centsText, parseCents, parseInteger } from "./number-text";
import { changedFields, costInput, isAmountText } from "./use-service-record-form";

// Formulario de una multa (RF-VEH-27) sin interfaz, común a la web y la aplicación. Propone el pronto
// pago según el perfil de país.

export const MAX_FINE_POINTS = 12;

export interface FineDraft {
  offenseDate: string;
  description: string;
  fullAmount: string;
  notifiedOn: string;
  reducedAmount: string;
  reducedUntilDate: string;
  authority: string;
  referenceNumber: string;
  location: string;
  points: string;
  driverMemberId: string | null;
  notes: string;
  /** Solo cuentan en una ya pagada. */
  paidOn: string;
  paidAmount: string;
}

export const newFineDraft = (today: PlainDate): FineDraft => ({
  offenseDate: today,
  description: "",
  fullAmount: "",
  notifiedOn: "",
  reducedAmount: "",
  reducedUntilDate: "",
  authority: "",
  referenceNumber: "",
  location: "",
  points: "",
  driverMemberId: null,
  notes: "",
  paidOn: "",
  paidAmount: "",
});

export const fineToDraft = (fine: FineDetail, decimal = ","): FineDraft => ({
  offenseDate: fine.offenseDate,
  description: fine.description,
  fullAmount: centsText(fine.fullAmountCents, decimal),
  notifiedOn: fine.notifiedOn ?? "",
  reducedAmount: centsText(fine.reducedAmountCents, decimal),
  reducedUntilDate: fine.reducedUntilDate ?? "",
  authority: fine.authority ?? "",
  referenceNumber: fine.referenceNumber ?? "",
  location: fine.location ?? "",
  points: fine.pointsDeducted === 0 ? "" : String(fine.pointsDeducted),
  driverMemberId: fine.driverMemberId,
  notes: fine.notes ?? "",
  paidOn: fine.paidOn ?? "",
  paidAmount: centsText(fine.amountCents, decimal),
});

/** Pronto pago que propone el perfil para lo escrito; vacío, sin propuesta. */
export function proposedReduction(profile: string, draft: Pick<FineDraft, "notifiedOn" | "fullAmount">, decimal = ","): Pick<FineDraft, "reducedAmount" | "reducedUntilDate"> {
  const suggested = suggestReducedFine(profile, { notifiedOn: isPlainDate(draft.notifiedOn) ? draft.notifiedOn : null, fullAmountCents: parseCents(draft.fullAmount) });
  return { reducedAmount: centsText(suggested?.reducedAmountCents, decimal), reducedUntilDate: suggested?.reducedUntilDate ?? "" };
}

const parsePoints = (text: string): number | null => (text.trim() === "" ? 0 : parseInteger(text, 0, MAX_FINE_POINTS));
export type FineProblem = "description" | "offenseDate" | "fullAmount" | "notifiedOn" | "reducedAmount" | "reducedUntilDate" | "points" | "paidOn" | "paidAmount";

export function fineProblem(draft: FineDraft, today: PlainDate, isPaid = false): FineProblem | null {
  if (draft.description.trim() === "") return "description";
  if (!isPlainDate(draft.offenseDate) || draft.offenseDate > today) return "offenseDate";
  const full = parseCents(draft.fullAmount);
  if (full === null) return "fullAmount";
  if (draft.notifiedOn !== "" && (!isPlainDate(draft.notifiedOn) || draft.notifiedOn > today || draft.notifiedOn < draft.offenseDate)) return "notifiedOn";
  if (!isAmountText(draft.reducedAmount) || (parseCents(draft.reducedAmount) ?? 0) > full) return "reducedAmount";
  // Un importe reducido sin su plazo no se aplicaría nunca.
  if (draft.reducedUntilDate === "" ? draft.reducedAmount.trim() !== "" : !isPlainDate(draft.reducedUntilDate) || draft.reducedUntilDate < (draft.notifiedOn || draft.offenseDate)) return "reducedUntilDate";
  if (parsePoints(draft.points) === null) return "points";
  if (!isPaid) return null;
  if (!isPlainDate(draft.paidOn) || draft.paidOn > today || draft.paidOn < draft.offenseDate) return "paidOn";
  return parseCents(draft.paidAmount) === null ? "paidAmount" : null;
}

const fields = (draft: FineDraft) => ({
  offenseDate: draft.offenseDate,
  description: draft.description.trim(),
  fullAmountCents: parseCents(draft.fullAmount) ?? 0,
  notifiedOn: draft.notifiedOn || null,
  // Vacío va como `null`: se ha visto la propuesta y se ha quitado.
  reducedAmountCents: draft.reducedAmount.trim() === "" ? null : parseCents(draft.reducedAmount),
  reducedUntilDate: draft.reducedUntilDate || null,
  authority: draft.authority.trim() || null,
  referenceNumber: draft.referenceNumber.trim() || null,
  location: draft.location.trim() || null,
  pointsDeducted: parsePoints(draft.points) ?? 0,
  driverMemberId: draft.driverMemberId,
  notes: draft.notes.trim() || null,
});

export const fineCreateInput = (draft: FineDraft): CreateFineInput => fields(draft);

/** Solo lo que cambia; el pago y su coste, solo en una pagada. */
export function fineUpdateInput(draft: FineDraft, fine: FineDetail, cost?: CostOptions): UpdateFineInput {
  const changes: UpdateFineInput = changedFields(fields(draft), fields(fineToDraft(fine)));
  if (fine.status !== "PAID") return changes;
  const { amountCents, cost: options } = costInput(draft.paidAmount, cost, fine.amountCents);
  return {
    ...changes,
    ...(draft.paidOn === fine.paidOn ? {} : { paidOn: draft.paidOn }),
    ...(amountCents === undefined || amountCents === null ? {} : { amountCents }),
    ...(options ? { cost: options } : {}),
  };
}

/** Con `fine`, edita: lo guardado no se propone de nuevo. */
export function useFineForm({ today, profile, fine, decimal }: { today: PlainDate; profile: string; fine?: FineDetail | undefined; decimal?: string | undefined }) {
  const [typed, setTyped] = useState(() => (fine ? fineToDraft(fine, decimal) : newFineDraft(today)));
  // Notificada y sin pronto pago: ya se quitó a propósito.
  const seen = Boolean(fine && fine.notifiedOn !== null);
  const [touched, setTouched] = useState(() => ({ reducedAmount: seen || typed.reducedAmount !== "", reducedUntilDate: seen || typed.reducedUntilDate !== "" }));
  const proposed = proposedReduction(profile, typed, decimal);
  const draft: FineDraft = {
    ...typed,
    ...(touched.reducedAmount ? {} : { reducedAmount: proposed.reducedAmount }),
    ...(touched.reducedUntilDate ? {} : { reducedUntilDate: proposed.reducedUntilDate }),
  };
  return {
    /** Con el pronto pago propuesto mientras no se escriba otro. */
    draft,
    set: (patch: Partial<FineDraft>) => {
      setTouched((current) => ({ reducedAmount: current.reducedAmount || patch.reducedAmount !== undefined, reducedUntilDate: current.reducedUntilDate || patch.reducedUntilDate !== undefined }));
      setTyped((current) => ({ ...current, ...patch }));
    },
    /** Algo del pronto pago que se ve es la propuesta. */
    isProposed: (!touched.reducedUntilDate && draft.reducedUntilDate !== "") || (!touched.reducedAmount && draft.reducedAmount !== ""),
    problem: fineProblem(draft, today, fine?.status === "PAID"),
  };
}
