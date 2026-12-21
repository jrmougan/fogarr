import type { Cost } from "@fogarr/core/contract";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { InterventionDetail } from "@fogarr/module-maintenance/contract";
import { MAINTENANCE_INTERVENTION_KINDS, type CostInput, type CreateInterventionInput, type MaintenanceInterventionKind, type UpdateInterventionInput } from "@fogarr/module-maintenance/domain/types";
import { changedFields, MAX_MINUTES, wholeNumber } from "./task-draft";

// Formulario de un trabajo realizado: del borrador a la entrada de la API.

/** Las que se pueden elegir: `TASK_COMPLETION` solo la crea completar una tarea. */
export type ManualKind = Exclude<MaintenanceInterventionKind, "TASK_COMPLETION">;
export const MANUAL_KINDS = MAINTENANCE_INTERVENTION_KINDS.filter((kind): kind is ManualKind => kind !== "TASK_COMPLETION");

export interface InterventionDraft {
  title: string;
  kind: ManualKind;
  propertyId: string;
  assetId: string;
  performedOn: string;
  /** `null`: un profesional. */
  performedByMemberId: string | null;
  contactId: string | null;
  notes: string;
  minutes: string;
}

export const newInterventionDraft = (today: PlainDate, memberId: string, preset: { propertyId?: string | undefined; assetId?: string | undefined }): InterventionDraft => ({
  title: "",
  kind: "REPAIR",
  propertyId: preset.propertyId ?? "",
  assetId: preset.assetId ?? "",
  performedOn: today,
  performedByMemberId: memberId,
  contactId: null,
  notes: "",
  minutes: "",
});

export const interventionToDraft = (item: InterventionDetail): InterventionDraft => ({
  title: item.title,
  kind: MANUAL_KINDS.find((kind) => kind === item.kind) ?? "OTHER",
  propertyId: item.propertyId,
  assetId: item.assetId ?? "",
  performedOn: item.performedOn,
  performedByMemberId: item.performedByMemberId,
  contactId: item.contactId,
  notes: item.notes ?? "",
  minutes: item.durationMinutes === null ? "" : String(item.durationMinutes),
});

export type InterventionDraftError = "title" | "performedOn" | "minutes";

export function interventionDraftError(draft: InterventionDraft, today: PlainDate): InterventionDraftError | null {
  if (draft.title.trim() === "") return "title";
  if (!isPlainDate(draft.performedOn) || draft.performedOn > today) return "performedOn";
  return draft.minutes.trim() !== "" && wholeNumber(draft.minutes, 1, MAX_MINUTES) === null ? "minutes" : null;
}

const fields = (draft: InterventionDraft) => ({
  title: draft.title.trim(),
  kind: draft.kind,
  performedOn: draft.performedOn,
  performedByMemberId: draft.performedByMemberId,
  contactId: draft.contactId,
  notes: draft.notes.trim() || null,
  durationMinutes: draft.minutes.trim() === "" ? null : Number(draft.minutes),
});

/** Una visita de una incidencia (`issueId`) hereda su vivienda y su elemento: no se envían. */
export function interventionCreateInput(draft: InterventionDraft, cost: CostInput | undefined, issueId?: string): CreateInterventionInput {
  if (issueId) return { ...fields(draft), issueId, ...(cost ? { cost } : {}) };
  return { ...fields(draft), ...(draft.propertyId ? { propertyId: draft.propertyId } : {}), ...(draft.assetId ? { assetId: draft.assetId } : {}), ...(cost ? { cost } : {}) };
}

/** ¿Cambia algo del coste? Reenviarlo igual tocaría su gasto sin necesidad. */
const costChanged = (next: CostInput, saved: Cost): boolean => next.amountCents !== saved.amountCents || next.date !== saved.date || next.paidByMemberId !== saved.paidByMemberId || next.createExpense === true;

/**
 * Solo lo que cambia. `cost`: el del formulario; `undefined`, sin coste, que quita el que hubiera
 * (y su gasto, según `deleteExpense`).
 */
export function interventionUpdateInput(draft: InterventionDraft, original: InterventionDraft, cost: { next: CostInput | undefined; saved: Cost | null; deleteExpense: boolean }): UpdateInterventionInput {
  const changes: UpdateInterventionInput = changedFields(fields(draft), fields(original));
  if (cost.next && (!cost.saved || costChanged(cost.next, cost.saved))) changes.cost = cost.next;
  if (!cost.next && cost.saved) {
    changes.cost = null;
    if (cost.saved.status === "LINKED") changes.deleteExpense = cost.deleteExpense;
  }
  return changes;
}
