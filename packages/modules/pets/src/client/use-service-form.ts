import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { isReservable, PET_SERVICE_KINDS, type PetServiceKind } from "../domain/enums";
import type { CostInput, CreateServiceRecordInput, ServiceRecord, UpdateServiceRecordInput } from "../domain/types";
import { changedValues, presentValues, textOrNull } from "./form-values";

export type { ServiceRecordDetail } from "../contract/schemas";

// Formulario de un servicio u otro gasto (RF-MAS-112) y del pago de una prima (RF-MAS-72), sin interfaz.

/** Lo que dura varios días lleva también su último día. */
const WITH_END: readonly PetServiceKind[] = ["BOARDING", "DAYCARE"];

export interface ServiceDraft {
  kind: PetServiceKind;
  title: string;
  startDate: string;
  endDate: string;
  contactId: string | null;
  notes: string;
}
export type ServiceProblem = "title" | "startDate" | "endDate";

const serviceToDraft = (record: ServiceRecord): ServiceDraft => ({
  kind: isKnownValue(PET_SERVICE_KINDS, record.kind) ? record.kind : "OTHER",
  title: record.title,
  startDate: record.startDate,
  endDate: record.endDate ?? "",
  contactId: record.contactId,
  notes: record.notes ?? "",
});

export function serviceProblem(draft: ServiceDraft, today: PlainDate, savedDate?: string): ServiceProblem | null {
  if (draft.title.trim() === "") return "title";
  // Lo que se reserva puede estar por llegar; una tasa, una prima o un accesorio se apuntan al pagarlos.
  if (!isPlainDate(draft.startDate) || (draft.startDate > today && !isReservable(draft.kind) && draft.startDate !== savedDate)) return "startDate";
  return draft.endDate === "" || (isPlainDate(draft.endDate) && draft.endDate >= draft.startDate) ? null : "endDate";
}

const fields = (draft: ServiceDraft) => ({
  kind: draft.kind,
  title: draft.title.trim(),
  startDate: draft.startDate,
  endDate: draft.endDate || null,
  contactId: draft.contactId,
  notes: textOrNull(draft.notes),
});

/** `owner`: la mascota o la póliza que se paga. */
export function serviceCreateInput(draft: ServiceDraft, owner: { id?: string; petId?: string; policyId?: string }, cost?: CostInput | null): CreateServiceRecordInput {
  const all = fields(draft);
  return { ...presentValues(all), kind: all.kind, title: all.title, ...owner, ...(cost ? { cost } : {}) };
}
/** Solo lo que cambia. */
export const serviceUpdateInput = (draft: ServiceDraft, record: ServiceRecord, cost?: CostInput | null): UpdateServiceRecordInput => ({
  ...changedValues(fields(draft), fields(serviceToDraft(record))),
  ...(cost === undefined ? {} : { cost }),
});

/** Mientras no se escriba otro, el nombre es el del tipo (`kindTitle`). */
export function useServiceForm({ today, record, kind, kindTitle }: { today: PlainDate; record?: ServiceRecord | undefined; kind: PetServiceKind; kindTitle(kind: PetServiceKind): string }) {
  const [typed, setTyped] = useState<Partial<ServiceDraft>>({});
  const base = record ? serviceToDraft(record) : { kind, title: kindTitle(typed.kind ?? kind), startDate: today, endDate: "", contactId: null, notes: "" };
  const draft: ServiceDraft = { ...base, ...typed };
  return { draft, isBooking: isPlainDate(draft.startDate) && draft.startDate > today, canBook: isReservable(draft.kind), problem: serviceProblem(draft, today, record?.startDate), showsEnd: WITH_END.includes(draft.kind) || draft.endDate !== "", set: (patch: Partial<ServiceDraft>) => setTyped((current) => ({ ...current, ...patch })) };
}
