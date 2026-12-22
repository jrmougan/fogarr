import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import type { VetVisitDetail } from "../contract/schemas";
import type { PetWeightUnit } from "../domain/settings";
import { PET_VISIT_REASONS, type CarePlan, type CostInput, type CreateVisitInput, type PetDetail, type PetVisitReason, type UpdateVisitInput } from "../domain/types";
import { changedValues, presentValues, textOrNull } from "./form-values";
import { parseWeight, weightText } from "./number-text";
import { matchingPlan, nextAfterRecord, usualVet } from "./use-health-record-form";

export type { VetVisitDetail } from "../contract/schemas";

// Formulario de una visita al veterinario (RF-MAS-50 a 52) sin interfaz, común a la web y la aplicación.
// Tiene dos formas: la programada (fecha, hora, clínica y motivo) y la hecha, que añade lo que pasó.

export const VISIT_PLAN_KINDS = ["CHECKUP"] as const;

export type VisitMode = "SCHEDULED" | "COMPLETED";

export interface VisitDraft {
  visitDate: string;
  /** "HH:mm" en la zona del hogar; vacía, sin hora. */
  startTime: string;
  reason: PetVisitReason;
  reasonText: string;
  contactId: string | null;
  vetName: string;
  notes: string;
  // Solo en una hecha.
  diagnosis: string;
  /** En la unidad del hogar. */
  weight: string;
  followUpDate: string;
  carePlanId: string | null;
}
export type VisitProblem = "visitDate" | "startTime" | "weight" | "followUpDate";

export const newVisitDraft = (today: PlainDate, mode: VisitMode, contactId: string | null = null): VisitDraft => ({
  // La de una cita se elige: proponer hoy acabaría en una cita para hoy sin querer.
  visitDate: mode === "COMPLETED" ? today : "",
  startTime: "",
  reason: "CHECKUP",
  reasonText: "",
  contactId,
  vetName: "",
  notes: "",
  diagnosis: "",
  weight: "",
  followUpDate: "",
  carePlanId: null,
});
export const visitToDraft = (visit: VetVisitDetail, unit: PetWeightUnit, decimal: string): VisitDraft => ({
  visitDate: visit.visitDate,
  startTime: visit.startTime ?? "",
  reason: isKnownValue(PET_VISIT_REASONS, visit.reason) ? visit.reason : "OTHER",
  reasonText: visit.reasonText ?? "",
  contactId: visit.contactId,
  vetName: visit.vetName ?? "",
  notes: visit.notes ?? "",
  diagnosis: visit.diagnosis ?? "",
  weight: weightText(visit.weightGrams, unit, decimal),
  followUpDate: visit.followUpDate ?? "",
  carePlanId: visit.carePlanId,
});

export function visitProblem(draft: VisitDraft, mode: VisitMode, unit: PetWeightUnit, today: PlainDate, savedDate?: string): VisitProblem | null {
  if (!isPlainDate(draft.visitDate)) return "visitDate";
  // Una cita que ya pasó se puede corregir sin moverla; una nueva o movida, no puede caer en el pasado.
  if (mode === "COMPLETED" ? draft.visitDate > today : draft.visitDate < today && draft.visitDate !== savedDate) return "visitDate";
  if (draft.startTime !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.startTime)) return "startTime";
  if (mode === "SCHEDULED") return null;
  if (draft.weight.trim() !== "" && parseWeight(draft.weight, unit) === null) return "weight";
  return draft.followUpDate === "" || (isPlainDate(draft.followUpDate) && draft.followUpDate >= draft.visitDate) ? null : "followUpDate";
}

const plannedFields = (draft: VisitDraft) => ({
  visitDate: draft.visitDate,
  startTime: draft.startTime || null,
  reason: draft.reason,
  reasonText: textOrNull(draft.reasonText),
  contactId: draft.contactId,
  vetName: textOrNull(draft.vetName),
  notes: textOrNull(draft.notes),
});
const fields = (draft: VisitDraft, mode: VisitMode, unit: PetWeightUnit) => ({
  ...plannedFields(draft),
  // El peso, el diagnóstico y el coste solo valen en una hecha: en una programada el servidor los rechaza.
  ...(mode === "COMPLETED" ? { diagnosis: textOrNull(draft.diagnosis), weightGrams: parseWeight(draft.weight, unit), followUpDate: draft.followUpDate || null, carePlanId: draft.carePlanId } : {}),
});

export const visitCreateInput = (draft: VisitDraft, mode: VisitMode, petId: string, unit: PetWeightUnit, cost?: CostInput | null): CreateVisitInput => ({
  ...presentValues(fields(draft, mode, unit)),
  petId,
  status: mode,
  visitDate: draft.visitDate,
  ...(cost && mode === "COMPLETED" ? { cost } : {}),
});
/** Solo lo que cambia: al editar y también al dar por hecha una programada, que ya tiene lo demás. */
export const visitUpdateInput = (draft: VisitDraft, visit: VetVisitDetail, mode: VisitMode, unit: PetWeightUnit, cost?: CostInput | null): UpdateVisitInput => ({
  ...changedValues(fields(draft, mode, unit), fields(visitToDraft(visit, unit, "."), mode, unit)),
  ...(cost === undefined || mode !== "COMPLETED" ? {} : { cost }),
});

/** `completing`: la programada pasa a hecha; su día es el de la cita o, si es posterior, hoy. */
export function visitForm({
  today,
  pet,
  plans,
  unit,
  decimal,
  mode,
  visit,
  completing = false,
  initial,
}: {
  today: PlainDate;
  pet: Pick<PetDetail, "primaryVetContactId" | "primaryVetContact">;
  plans: readonly CarePlan[];
  unit: PetWeightUnit;
  decimal: string;
  mode: VisitMode;
  visit?: VetVisitDetail | undefined;
  completing?: boolean;
  initial?: Partial<VisitDraft> | undefined;
}, typed: Partial<VisitDraft> = {}) {
  const saved = visit ? visitToDraft(visit, unit, decimal) : null;
  const base: VisitDraft = saved ? { ...saved, ...(completing && saved.visitDate > today ? { visitDate: today, startTime: "" } : {}) } : { ...newVisitDraft(today, mode, usualVet(pet)), ...initial };
  const reason = typed.reason ?? base.reason;
  // Solo una revisión cumple sola una pauta de revisión; las vacunas y desparasitaciones tienen su registro.
  const proposes = mode === "COMPLETED" && (visit === undefined || completing) && base.carePlanId === null && reason === "CHECKUP";
  const carePlanId = typed.carePlanId === undefined ? (proposes ? (matchingPlan(plans, VISIT_PLAN_KINDS)?.id ?? null) : base.carePlanId) : typed.carePlanId;
  const draft: VisitDraft = { ...base, ...typed, carePlanId };
  const plan = plans.find((item) => item.id === carePlanId) ?? null;
  return {
    draft,
    problem: visitProblem(draft, mode, unit, today, visit?.visitDate),
    plan,
    nextDueDate: plan && mode === "COMPLETED" ? nextAfterRecord(plan, draft.visitDate, "", visit !== undefined && !completing) : null,
  };
}
export function useVisitForm(options: Parameters<typeof visitForm>[0]) {
  const [typed, setTyped] = useState<Partial<VisitDraft>>({});
  return { ...visitForm(options, typed), set: (patch: Partial<VisitDraft>) => setTyped((current) => ({ ...current, ...patch })) };
}
export type VisitFormState = ReturnType<typeof useVisitForm>;
