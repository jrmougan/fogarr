import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { PetWeightUnit } from "../domain/settings";
import type { CreateWeightInput } from "../domain/types";
import { parseWeight } from "./number-text";

// Alta de un pesaje (RF-MAS-06) sin interfaz, común a la web y la aplicación.

export interface WeightDraft {
  measuredOn: string;
  /** En la unidad del hogar. */
  weight: string;
  notes: string;
}
export type WeightProblem = "weight" | "measuredOn";

export const newWeightDraft = (today: PlainDate): WeightDraft => ({ measuredOn: today, weight: "", notes: "" });

export function weightProblem(draft: WeightDraft, unit: PetWeightUnit, today: PlainDate): WeightProblem | null {
  if (parseWeight(draft.weight, unit) === null) return "weight";
  return isPlainDate(draft.measuredOn) && draft.measuredOn <= today ? null : "measuredOn";
}

/** `null` si no es válido. */
export function weightInput(draft: WeightDraft, unit: PetWeightUnit, petId: string): CreateWeightInput | null {
  const weightGrams = parseWeight(draft.weight, unit);
  if (weightGrams === null || !isPlainDate(draft.measuredOn)) return null;
  const notes = draft.notes.trim();
  return { petId, weightGrams, measuredOn: draft.measuredOn, ...(notes ? { notes } : {}) };
}

export function useWeightForm({ petId, unit, today }: { petId: string; unit: PetWeightUnit; today: PlainDate }) {
  const [draft, setDraft] = useState(() => newWeightDraft(today));
  return {
    draft,
    set: (patch: Partial<WeightDraft>) => setDraft((current) => ({ ...current, ...patch })),
    reset: () => setDraft(newWeightDraft(today)),
    problem: weightProblem(draft, unit, today),
    input: () => weightInput(draft, unit, petId),
  };
}
