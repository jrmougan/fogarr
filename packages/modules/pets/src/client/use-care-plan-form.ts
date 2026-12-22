import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { addInterval, carePlanDue } from "../domain/care-plan-schedule";
import { PET_CARE_PLAN_KINDS, PET_INTERVAL_UNITS, type CarePlan, type CreateCarePlanInput, type PetCarePlanKind, type PetIntervalUnit, type UpdateCarePlanInput } from "../domain/types";
import { changedValues, textOrNull } from "./form-values";

// Formulario de una pauta preventiva (RF-MAS-30) sin interfaz, común a la web y la aplicación. La
// periodicidad nace VACÍA: la pone quien la escribe, nunca fogarr (RF-MAS-32 e).

export interface CarePlanDraft {
  kind: PetCarePlanKind;
  name: string;
  interval: string;
  unit: PetIntervalUnit;
  isRequired: boolean;
  /** «La última vez fue el…», sin registro. */
  baselineDoneOn: string;
  /** Próxima fecha a mano; vacía, se calcula. */
  nextDueDate: string;
  leadTimeDays: readonly number[];
  notes: string;
}
export type CarePlanProblem = "name" | "interval" | "baselineDoneOn" | "nextDueDate";

export const newCarePlanDraft = (leadTimeDays: readonly number[], kind: PetCarePlanKind = "VACCINATION"): CarePlanDraft => ({
  kind,
  name: "",
  interval: "",
  unit: "MONTH",
  isRequired: false,
  baselineDoneOn: "",
  nextDueDate: "",
  leadTimeDays,
  notes: "",
});

export const carePlanToDraft = (plan: CarePlan): CarePlanDraft => ({
  kind: isKnownValue(PET_CARE_PLAN_KINDS, plan.kind) ? plan.kind : "OTHER",
  name: plan.name,
  interval: String(plan.intervalValue),
  unit: isKnownValue(PET_INTERVAL_UNITS, plan.intervalUnit) ? plan.intervalUnit : "MONTH",
  isRequired: plan.isRequired,
  baselineDoneOn: plan.baselineDoneOn ?? "",
  nextDueDate: plan.isDueDateManual ? (plan.nextDueDate ?? "") : "",
  leadTimeDays: plan.leadTimeDays,
  notes: plan.notes ?? "",
});

/** Periodicidad tecleada: entero de 1 a 999. */
export function parseInterval(text: string): number | null {
  const value = /^\d{1,3}$/.test(text.trim()) ? Number(text.trim()) : 0;
  return value >= 1 ? value : null;
}

export function carePlanProblem(draft: CarePlanDraft, today: PlainDate): CarePlanProblem | null {
  if (draft.name.trim() === "") return "name";
  if (parseInterval(draft.interval) === null) return "interval";
  if (draft.baselineDoneOn !== "" && (!isPlainDate(draft.baselineDoneOn) || draft.baselineDoneOn > today)) return "baselineDoneOn";
  return draft.nextDueDate === "" || isPlainDate(draft.nextDueDate) ? null : "nextDueDate";
}

const fields = (draft: CarePlanDraft) => ({
  kind: draft.kind,
  name: draft.name.trim(),
  intervalValue: parseInterval(draft.interval) ?? 1,
  intervalUnit: draft.unit,
  isRequired: draft.isRequired,
  baselineDoneOn: draft.baselineDoneOn || null,
  nextDueDate: draft.nextDueDate || null,
  leadTimeDays: [...draft.leadTimeDays].sort((a, b) => b - a),
  notes: textOrNull(draft.notes),
});

export const carePlanCreateInput = (draft: CarePlanDraft, petId: string): CreateCarePlanInput => ({ petId, ...fields(draft) });
/** Solo lo que cambia. */
export const carePlanUpdateInput = (draft: CarePlanDraft, plan: CarePlan): UpdateCarePlanInput => changedValues(fields(draft), fields(carePlanToDraft(plan)));

/** «Próxima: …» que quedaría al guardar; `null` si faltan datos (la pauta no avisaría). */
export function carePlanPreview(draft: CarePlanDraft, plan?: CarePlan): PlainDate | null {
  const intervalValue = parseInterval(draft.interval);
  const baselineDoneOn = isPlainDate(draft.baselineDoneOn) ? draft.baselineDoneOn : null;
  const manualDueDate = isPlainDate(draft.nextDueDate) ? draft.nextDueDate : null;
  if (intervalValue === null) return manualDueDate;
  // El último registro, si no era la fecha dicha a mano. Si la próxima no sale de la periodicidad, la fija su «válida hasta».
  const last = plan?.lastDoneOn && plan.lastDoneOn !== plan.baselineDoneOn ? plan.lastDoneOn : null;
  const byInterval = last && plan ? addInterval(last, { intervalValue: plan.intervalValue, intervalUnit: carePlanToDraft(plan).unit }) : null;
  const validUntil = plan && !plan.isDueDateManual && plan.nextDueDate !== byInterval ? plan.nextDueDate : null;
  return carePlanDue({ intervalValue, intervalUnit: draft.unit, baselineDoneOn, manualDueDate }, last ? [{ doneOn: last, validUntil }] : []).nextDueDate;
}

/** Con `plan`, edita. */
export function useCarePlanForm({ today, leadTimeDays, plan, kind }: { today: PlainDate; leadTimeDays: readonly number[]; plan?: CarePlan | undefined; kind?: PetCarePlanKind | undefined }) {
  // Las antelaciones por defecto pueden llegar después de abrirse el formulario: solo se guarda lo tocado.
  const [typed, setTyped] = useState<Partial<CarePlanDraft>>({});
  const draft: CarePlanDraft = { ...(plan ? carePlanToDraft(plan) : newCarePlanDraft(leadTimeDays, kind)), ...typed };
  return {
    draft,
    set: (patch: Partial<CarePlanDraft>) => setTyped((current) => ({ ...current, ...patch })),
    problem: carePlanProblem(draft, today),
    nextDueDate: carePlanPreview(draft, plan),
  };
}
export type CarePlanFormState = ReturnType<typeof useCarePlanForm>;
