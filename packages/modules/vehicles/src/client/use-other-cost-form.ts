import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import type { OtherCostDetail } from "../contract/schemas";
import { VEHICLE_OTHER_COST_KINDS, type CostOptions, type CreateOtherCostInput, type UpdateOtherCostInput, type VehicleOtherCostKind } from "../domain/types";
import { centsText, parseCents, parseKm } from "./number-text";
import { changedFields, costInput, isKmText, kmText } from "./use-service-record-form";

// Formulario de otro coste (RF-VEH-29) sin interfaz, común a la web y la aplicación.

export interface OtherCostDraft {
  kind: VehicleOtherCostKind;
  costDate: string;
  description: string;
  amount: string;
  odometer: string;
}

export const newOtherCostDraft = (today: PlainDate): OtherCostDraft => ({ kind: "PARKING", costDate: today, description: "", amount: "", odometer: "" });

export const otherCostToDraft = (record: OtherCostDetail, decimal = ","): OtherCostDraft => ({
  kind: isKnownValue(VEHICLE_OTHER_COST_KINDS, record.kind) ? record.kind : "OTHER",
  costDate: record.costDate,
  description: record.description,
  amount: centsText(record.amountCents, decimal),
  odometer: kmText(record.odometerKm),
});

export type OtherCostProblem = "description" | "costDate" | "amount" | "odometer";

export function otherCostProblem(draft: OtherCostDraft, today: PlainDate): OtherCostProblem | null {
  if (draft.description.trim() === "") return "description";
  if (!isPlainDate(draft.costDate) || draft.costDate > today) return "costDate";
  if (parseCents(draft.amount) === null) return "amount";
  return isKmText(draft.odometer) ? null : "odometer";
}

const fields = (draft: OtherCostDraft) => ({ kind: draft.kind, costDate: draft.costDate, description: draft.description.trim(), odometerKm: parseKm(draft.odometer) });

export const otherCostCreateInput = (draft: OtherCostDraft, cost?: CostOptions): CreateOtherCostInput => ({ ...fields(draft), amountCents: parseCents(draft.amount) ?? 0, ...(cost ? { cost } : {}) });

/** Solo lo que cambia. */
export function otherCostUpdateInput(draft: OtherCostDraft, record: OtherCostDetail, cost?: CostOptions): UpdateOtherCostInput {
  const { amountCents, cost: options } = costInput(draft.amount, cost, record.amountCents);
  return {
    ...changedFields(fields(draft), fields(otherCostToDraft(record))),
    ...(amountCents === undefined || amountCents === null ? {} : { amountCents }),
    ...(options ? { cost: options } : {}),
  };
}

/** `kindLabel`: el nombre del tipo, que sirve de descripción hasta que se escribe otra. Con `record`, edita. */
export function useOtherCostForm({ today, record, decimal, kindLabel }: { today: PlainDate; record?: OtherCostDetail | undefined; decimal?: string | undefined; kindLabel(kind: VehicleOtherCostKind): string }) {
  const [typed, setTyped] = useState(() => (record ? otherCostToDraft(record, decimal) : newOtherCostDraft(today)));
  const [described, setDescribed] = useState(record !== undefined);
  const draft: OtherCostDraft = described ? typed : { ...typed, description: typed.kind === "OTHER" ? "" : kindLabel(typed.kind) };
  return {
    draft,
    set: (patch: Partial<OtherCostDraft>) => {
      if (patch.description !== undefined) setDescribed(true);
      setTyped((current) => ({ ...current, ...patch }));
    },
    problem: otherCostProblem(draft, today),
  };
}
