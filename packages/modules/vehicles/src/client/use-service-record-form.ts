import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import type { ServiceRecordDetail } from "../contract/schemas";
import { VEHICLE_SERVICE_KINDS, type CostOptions, type CreateServiceRecordInput, type ServicePlan, type UpdateServiceRecordInput, type VehicleServiceKind } from "../domain/types";
import { centsText, parseCents, parseKm } from "./number-text";

// Formulario de una intervención (RF-VEH-16 y RF-VEH-17) sin interfaz, común a la web y la aplicación.

export const MAX_TITLE_LENGTH = 120;

/** Un campo de kilómetros vacío vale; uno que no se entiende, no. */
export const isKmText = (text: string): boolean => text.trim() === "" || parseKm(text) !== null;
export const kmText = (km: number | null | undefined): string => (km === null || km === undefined ? "" : String(km));
export const isAmountText = (text: string): boolean => text.trim() === "" || parseCents(text) !== null;

/**
 * El importe y su coste (RF-VEH-39). En una edición (`saved`), solo lo que cambia: reenviarlo igual
 * tocaría un gasto que quizá ya está liquidado. Vaciar el importe quita el coste.
 */
export function costInput(amount: string, options: CostOptions | undefined, saved?: number | null): { amountCents?: number | null; cost?: CostOptions } {
  const amountCents = amount.trim() === "" ? null : parseCents(amount);
  return { ...(amountCents === (saved ?? null) ? {} : { amountCents }), ...(amountCents !== null && options ? { cost: options } : {}) };
}

export interface ServiceRecordDraft {
  kind: VehicleServiceKind;
  serviceDate: string;
  odometer: string;
  title: string;
  workshopContactId: string | null;
  isSelfService: boolean;
  description: string;
  /** Vacío: sin coste. */
  amount: string;
  warrantyUntilDate: string;
  warrantyUntilKm: string;
  servicePlanIds: string[];
}

type PlanOption = Pick<ServicePlan, "id" | "title" | "isActive" | "status" | "intervalKm">;

/** Los que se marcan solos al abrir: el que se ha pulsado y los que vencen o ya han vencido (RF-VEH-17). */
export const suggestedPlanIds = (plans: readonly PlanOption[], planId?: string): string[] =>
  plans.filter((plan) => plan.id === planId || (plan.isActive && (plan.status === "DUE_SOON" || plan.status === "OVERDUE"))).map((plan) => plan.id);

/** Los que se ofrecen: los activos y los que ya estén marcados. El pulsado, primero. */
export function offeredPlans<T extends PlanOption>(plans: readonly T[], selected: readonly string[], planId?: string): T[] {
  return plans.filter((plan) => plan.isActive || selected.includes(plan.id)).sort((a, b) => Number(b.id === planId) - Number(a.id === planId));
}

/** «Cambio de aceite, Filtro de aire»: lo que se propone mientras no se escriba otro. */
export function titleFromPlans(plans: readonly PlanOption[], ids: readonly string[]): string {
  let title = "";
  for (const plan of plans) {
    if (!ids.includes(plan.id)) continue;
    const longer = title ? `${title}, ${plan.title}` : plan.title;
    if (longer.length > MAX_TITLE_LENGTH) break;
    title = longer;
  }
  return title;
}

export const serviceRecordToDraft = (record: ServiceRecordDetail, decimal = ","): ServiceRecordDraft => ({
  kind: isKnownValue(VEHICLE_SERVICE_KINDS, record.kind) ? record.kind : "OTHER",
  serviceDate: record.serviceDate,
  odometer: kmText(record.odometerKm),
  title: record.title,
  workshopContactId: record.workshopContactId,
  isSelfService: record.isSelfService,
  description: record.description ?? "",
  amount: centsText(record.amountCents, decimal),
  warrantyUntilDate: record.warrantyUntilDate ?? "",
  warrantyUntilKm: kmText(record.warrantyUntilKm),
  servicePlanIds: record.plans.map((plan) => plan.id),
});

/** Con `issue`, la reparación de esa avería (RF-VEH-19): no da por hecho ningún mantenimiento. */
export function newServiceRecordDraft(today: PlainDate, plans: readonly PlanOption[], planId?: string, issue?: { title: string }): ServiceRecordDraft {
  const servicePlanIds = issue ? [] : suggestedPlanIds(plans, planId);
  return {
    kind: issue ? "REPAIR" : "MAINTENANCE",
    serviceDate: today,
    odometer: "",
    title: issue ? issue.title : titleFromPlans(offeredPlans(plans, servicePlanIds, planId), servicePlanIds),
    workshopContactId: null,
    isSelfService: false,
    description: "",
    amount: "",
    warrantyUntilDate: "",
    warrantyUntilKm: "",
    servicePlanIds,
  };
}

export type ServiceRecordProblem = "title" | "serviceDate" | "odometer" | "amount" | "warrantyUntilDate" | "warrantyUntilKm";

export function serviceRecordProblem(draft: ServiceRecordDraft, today: PlainDate): ServiceRecordProblem | null {
  if (draft.title.trim() === "") return "title";
  if (!isPlainDate(draft.serviceDate) || draft.serviceDate > today) return "serviceDate";
  if (!isKmText(draft.odometer)) return "odometer";
  if (!isAmountText(draft.amount)) return "amount";
  if (draft.warrantyUntilDate !== "" && (!isPlainDate(draft.warrantyUntilDate) || draft.warrantyUntilDate < draft.serviceDate)) return "warrantyUntilDate";
  return isKmText(draft.warrantyUntilKm) ? null : "warrantyUntilKm";
}

const fields = (draft: ServiceRecordDraft) => ({
  kind: draft.kind,
  serviceDate: draft.serviceDate,
  odometerKm: parseKm(draft.odometer),
  title: draft.title.trim(),
  // «Hecho por mí» y un taller se excluyen.
  workshopContactId: draft.isSelfService ? null : draft.workshopContactId,
  isSelfService: draft.isSelfService,
  description: draft.description.trim() || null,
  warrantyUntilDate: draft.warrantyUntilDate || null,
  warrantyUntilKm: parseKm(draft.warrantyUntilKm),
});

export const serviceRecordCreateInput = (draft: ServiceRecordDraft, cost?: CostOptions): CreateServiceRecordInput => ({ ...fields(draft), servicePlanIds: draft.servicePlanIds, ...costInput(draft.amount, cost) });

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((item) => b.includes(item));

/** Lo que cambia de `next` respecto a `previous`. */
export function changedFields<T extends object>(next: T, previous: T): Partial<T> {
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== previous[key as keyof T])) as Partial<T>;
}

/** Solo lo que cambia. Guardar una «pendiente de completar» sin cambios la da por completa (RF-VEH-17 c). */
export function serviceRecordUpdateInput(draft: ServiceRecordDraft, record: ServiceRecordDetail, cost?: CostOptions): UpdateServiceRecordInput {
  const original = serviceRecordToDraft(record);
  const changes: UpdateServiceRecordInput = {
    ...changedFields(fields(draft), fields(original)),
    ...(sameSet(draft.servicePlanIds, original.servicePlanIds) ? {} : { servicePlanIds: draft.servicePlanIds }),
    ...costInput(draft.amount, cost, record.amountCents),
  };
  return record.needsReview && Object.keys(changes).length === 0 ? { title: draft.title.trim() } : changes;
}

export interface ServiceRecordForm {
  draft: ServiceRecordDraft;
  set(patch: Partial<Omit<ServiceRecordDraft, "servicePlanIds">>): void;
  /** Los planes que se pueden marcar, el pulsado primero. */
  plans: ServicePlan[];
  togglePlan(planId: string, selected: boolean): void;
  /** Hay un plan por kilómetros marcado y no se dice con cuántos se hizo: no se sabrá cuándo vuelve a tocar. */
  missesOdometer: boolean;
  problem: ServiceRecordProblem | null;
}

/** `planId`: el plan cuyo «Hecho» se ha pulsado; `issue`: la avería que se repara. Con `record`, edita. */
export function useServiceRecordForm({ today, plans, planId, issue, record, decimal }: { today: PlainDate; plans: readonly ServicePlan[]; planId?: string | undefined; issue?: { title: string } | undefined; record?: ServiceRecordDetail | undefined; decimal?: string | undefined }): ServiceRecordForm {
  const [draft, setDraft] = useState(() => (record ? serviceRecordToDraft(record, decimal) : newServiceRecordDraft(today, plans, planId, issue)));
  const [initialPlanIds] = useState(draft.servicePlanIds);
  // En un alta, el título sigue a los planes marcados hasta que se escribe otro.
  const [followsPlans, setFollowsPlans] = useState(!record && !issue);
  const offered = offeredPlans(plans, [...initialPlanIds, ...draft.servicePlanIds], planId);
  return {
    draft,
    set: (patch) => {
      if (patch.title !== undefined) setFollowsPlans(false);
      setDraft((current) => ({ ...current, ...patch }));
    },
    plans: offered,
    togglePlan: (id, selected) =>
      setDraft((current) => {
        const servicePlanIds = selected ? [...current.servicePlanIds.filter((item) => item !== id), id] : current.servicePlanIds.filter((item) => item !== id);
        return { ...current, servicePlanIds, ...(followsPlans ? { title: titleFromPlans(offered, servicePlanIds) } : {}) };
      }),
    missesOdometer: draft.odometer.trim() === "" && offered.some((plan) => plan.intervalKm !== null && draft.servicePlanIds.includes(plan.id)),
    problem: serviceRecordProblem(draft, today),
  };
}
