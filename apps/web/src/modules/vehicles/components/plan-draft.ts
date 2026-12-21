import { changedFields, isKmText, kmText } from "@fogarr/module-vehicles/client/use-service-record-form";
import type { ServicePlan } from "@fogarr/module-vehicles/domain/types";
import { daysBetween } from "@fogarr/module-vehicles/domain/odometer-rules";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { parseInteger, parseKm } from "./numbers";

// Formulario de un plan de mantenimiento (RF-VEH-13) y sus barras de progreso (RF-VEH-14).

const MAX_INTERVAL_KM = 1_000_000;
const MAX_INTERVAL_MONTHS = 600;

export interface PlanDraft {
  title: string;
  intervalKm: string;
  intervalMonths: string;
  baselineDate: string;
  baselineOdometer: string;
  notes: string;
  isActive: boolean;
}

export const newPlanDraft = (): PlanDraft => ({ title: "", intervalKm: "", intervalMonths: "", baselineDate: "", baselineOdometer: "", notes: "", isActive: true });

export const planToDraft = (plan: ServicePlan): PlanDraft => ({
  title: plan.title,
  intervalKm: kmText(plan.intervalKm),
  intervalMonths: kmText(plan.intervalMonths),
  baselineDate: plan.lastDoneDate,
  baselineOdometer: kmText(plan.lastDoneOdometerKm),
  notes: plan.notes ?? "",
  isActive: plan.isActive,
});

export type PlanProblem = "title" | "interval" | "intervalKm" | "intervalMonths" | "baselineDate" | "baselineOdometer";

const intervalKm = (text: string): number | null => {
  const km = parseKm(text);
  return km !== null && km >= 1 && km <= MAX_INTERVAL_KM ? km : null;
};
const intervalMonths = (text: string): number | null => parseInteger(text, 1, MAX_INTERVAL_MONTHS);

export function planProblem(draft: PlanDraft, today: PlainDate): PlanProblem | null {
  if (draft.title.trim() === "") return "title";
  if (draft.intervalKm.trim() === "" && draft.intervalMonths.trim() === "") return "interval";
  if (draft.intervalKm.trim() !== "" && intervalKm(draft.intervalKm) === null) return "intervalKm";
  if (draft.intervalMonths.trim() !== "" && intervalMonths(draft.intervalMonths) === null) return "intervalMonths";
  if (draft.baselineDate !== "" && (!isPlainDate(draft.baselineDate) || draft.baselineDate > today)) return "baselineDate";
  return isKmText(draft.baselineOdometer) ? null : "baselineOdometer";
}

const fields = (draft: PlanDraft) => ({ title: draft.title.trim(), intervalKm: intervalKm(draft.intervalKm), intervalMonths: intervalMonths(draft.intervalMonths), notes: draft.notes.trim() || null });
const baseline = (draft: PlanDraft) => ({ baselineDate: draft.baselineDate || undefined, baselineOdometerKm: parseKm(draft.baselineOdometer) ?? undefined });
const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };

/** Sin punto de partida, el servidor cuenta desde hoy y lo marca como estimado (RF-VEH-13 c). */
export const planCreateInput = (draft: PlanDraft) => ({ ...fields(draft), ...defined(baseline(draft)) });

/** Solo lo que cambia. El punto de partida, si no sale de una intervención. */
export function planUpdateInput(draft: PlanDraft, plan: ServicePlan) {
  const original = planToDraft(plan);
  return {
    ...changedFields({ ...fields(draft), isActive: draft.isActive }, { ...fields(original), isActive: original.isActive }),
    ...(plan.lastServiceRecordId === null && draft.baselineDate !== "" && draft.baselineDate !== original.baselineDate ? { baselineDate: draft.baselineDate } : {}),
    ...(plan.lastServiceRecordId === null && parseKm(draft.baselineOdometer) !== plan.lastDoneOdometerKm ? { baselineOdometerKm: parseKm(draft.baselineOdometer) } : {}),
  };
}

export interface Progress {
  used: number;
  total: number;
  /** Lo que falta; negativo si se ha pasado. */
  left: number;
}

/** Cuánto se ha gastado de cada intervalo; `null` si el plan no lo tiene o no se sabe. */
export function planProgress(plan: Pick<ServicePlan, "intervalKm" | "remainingKm" | "lastDoneDate" | "nextDueDate">, today: PlainDate): { km: Progress | null; time: Progress | null } {
  const km = plan.intervalKm === null || plan.remainingKm === null ? null : { total: plan.intervalKm, left: plan.remainingKm, used: Math.max(0, plan.intervalKm - plan.remainingKm) };
  if (plan.nextDueDate === null) return { km, time: null };
  const total = Math.max(1, daysBetween(plan.lastDoneDate, plan.nextDueDate));
  const left = daysBetween(today, plan.nextDueDate);
  return { km, time: { total, left, used: Math.max(0, total - left) } };
}
