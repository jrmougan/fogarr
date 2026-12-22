import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { carePlanDue } from "../domain/care-plan-schedule";
import type { PetWeightUnit } from "../domain/settings";
import {
  PET_DEWORMING_TYPES,
  PET_INTERVAL_UNITS,
  type CarePlan,
  type CreateDewormingInput,
  type CreateVaccinationInput,
  type Deworming,
  type PetCarePlanKind,
  type PetDetail,
  type PetDewormingType,
  type UpdateDewormingInput,
  type UpdateVaccinationInput,
  type Vaccination,
} from "../domain/types";
import { changedValues, presentValues, textOrNull } from "./form-values";
import { parseWeight, weightText } from "./number-text";

// Formularios de una vacuna y de una desparasitación (RF-MAS-20, 21 y 31) sin interfaz, comunes a la web y
// la aplicación. Proponen la pauta que encaja y el veterinario habitual, y enseñan la próxima fecha.

// ---------------------------------------------------------------------------------------
// La pauta que cumple un registro

const normalized = (text: string) => text.trim().toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/** Pautas activas de esos tipos, la que antes vence primero; sin fecha, al final. */
const plansOfKinds = (plans: readonly CarePlan[], kinds: readonly string[]): CarePlan[] =>
  plans.filter((plan) => plan.isActive && kinds.includes(plan.kind)).sort((a, b) => (a.nextDueDate ?? "9999").localeCompare(b.nextDueDate ?? "9999"));

const fits = (plan: CarePlan, kinds: readonly PetCarePlanKind[]) => plan.kind === "OTHER" || (kinds as readonly string[]).includes(plan.kind);

/** Las que se pueden elegir en un registro: las de su tipo, las de tipo «otro» y la que ya tenga. */
export const selectablePlans = (plans: readonly CarePlan[], kinds: readonly PetCarePlanKind[], currentId: string | null): CarePlan[] => plans.filter((plan) => fits(plan, kinds) && (plan.isActive || plan.id === currentId));

/**
 * La pauta que se propone (RF-MAS-31 c): con un nombre escrito, solo la que se llama igual; sin nombre, la
 * de su tipo que antes vence. Un nombre distinto no arrastra ninguna: haría avanzar la que no es.
 */
export function matchingPlan(plans: readonly CarePlan[], kinds: readonly PetCarePlanKind[], name = ""): CarePlan | null {
  if (name.trim() === "") return plansOfKinds(plans, kinds)[0] ?? null;
  return plansOfKinds(plans, [...kinds, "OTHER"]).find((plan) => normalized(plan.name) === normalized(name)) ?? null;
}

export const dewormingPlanKinds = (type: PetDewormingType): PetCarePlanKind[] => [...(type === "EXTERNAL" ? [] : (["DEWORMING_INTERNAL"] as const)), ...(type === "INTERNAL" ? [] : (["DEWORMING_EXTERNAL"] as const))];

/**
 * «Próxima: …» de la pauta tras un registro. Uno anterior al último no la mueve. Al EDITAR no se sabe qué
 * registro mandaría si se lleva antes del último: entonces, `null`.
 */
export function nextAfterRecord(plan: CarePlan, doneOn: string, validUntil: string, editing = false): PlainDate | null {
  if (!isPlainDate(doneOn) || !isKnownValue(PET_INTERVAL_UNITS, plan.intervalUnit)) return null;
  if (editing && plan.lastDoneOn !== null && doneOn < plan.lastDoneOn) return null;
  const record = { doneOn, validUntil: isPlainDate(validUntil) ? validUntil : null };
  const last = plan.lastDoneOn === null || editing ? [] : [{ doneOn: plan.lastDoneOn, validUntil: plan.nextDueDate }];
  return carePlanDue({ intervalValue: plan.intervalValue, intervalUnit: plan.intervalUnit, baselineDoneOn: null, manualDueDate: null }, [...last, record]).nextDueDate;
}

/** El veterinario habitual, si sigue en la agenda. */
export const usualVet = (pet: Pick<PetDetail, "primaryVetContactId" | "primaryVetContact">): string | null => (pet.primaryVetContact?.archived ? null : pet.primaryVetContactId);

interface Shared {
  administeredOn: string;
  contactId: string | null;
  carePlanId: string | null;
  notes: string;
}

const isDeadline = (date: string, from: string) => date === "" || (isPlainDate(date) && date >= from);
const isDoneDay = (date: string, today: PlainDate) => isPlainDate(date) && date <= today;

// ---------------------------------------------------------------------------------------
// Vacuna

export interface VaccinationDraft extends Shared {
  name: string;
  /** Lo que cubre, separado por comas. */
  targets: string;
  productName: string;
  manufacturer: string;
  batchNumber: string;
  validUntilDate: string;
  administeredBy: string;
}
export type VaccinationProblem = "name" | "administeredOn" | "validUntilDate" | "targets";

export const VACCINATION_KINDS: readonly PetCarePlanKind[] = ["VACCINATION"];

const parseTargets = (text: string): string[] => [...new Set(text.split(",").map((part) => part.trim()).filter(Boolean))];

export const newVaccinationDraft = (today: PlainDate, contactId: string | null = null): VaccinationDraft => ({
  administeredOn: today,
  name: "",
  targets: "",
  productName: "",
  manufacturer: "",
  batchNumber: "",
  validUntilDate: "",
  administeredBy: "",
  contactId,
  carePlanId: null,
  notes: "",
});
export const vaccinationToDraft = (item: Vaccination): VaccinationDraft => ({
  administeredOn: item.administeredOn,
  name: item.name,
  targets: item.targets.join(", "),
  productName: item.productName ?? "",
  manufacturer: item.manufacturer ?? "",
  batchNumber: item.batchNumber ?? "",
  validUntilDate: item.validUntilDate ?? "",
  administeredBy: item.administeredBy ?? "",
  contactId: item.contactId,
  carePlanId: item.carePlanId,
  notes: item.notes ?? "",
});

export function vaccinationProblem(draft: VaccinationDraft, today: PlainDate): VaccinationProblem | null {
  if (draft.name.trim() === "") return "name";
  if (!isDoneDay(draft.administeredOn, today)) return "administeredOn";
  if (!isDeadline(draft.validUntilDate, draft.administeredOn)) return "validUntilDate";
  const targets = parseTargets(draft.targets);
  return targets.length > 20 || targets.some((target) => target.length > 60) ? "targets" : null;
}

const vaccinationFields = (draft: VaccinationDraft) => ({
  name: draft.name.trim(),
  administeredOn: draft.administeredOn,
  targets: parseTargets(draft.targets),
  productName: textOrNull(draft.productName),
  manufacturer: textOrNull(draft.manufacturer),
  batchNumber: textOrNull(draft.batchNumber),
  validUntilDate: draft.validUntilDate || null,
  administeredBy: textOrNull(draft.administeredBy),
  contactId: draft.contactId,
  carePlanId: draft.carePlanId,
  notes: textOrNull(draft.notes),
});
export const vaccinationCreateInput = (draft: VaccinationDraft, petId: string): CreateVaccinationInput => ({ ...presentValues(vaccinationFields(draft)), petId, name: draft.name.trim() });
export const vaccinationUpdateInput = (draft: VaccinationDraft, saved: Vaccination): UpdateVaccinationInput => changedValues(vaccinationFields(draft), vaccinationFields(vaccinationToDraft(saved)));

interface FormOptions {
  today: PlainDate;
  pet: Pick<PetDetail, "primaryVetContactId" | "primaryVetContact">;
  plans: readonly CarePlan[];
  /** La pauta desde la que se ha abierto. */
  planId?: string | undefined;
  /** El día de la visita en la que se hizo. */
  doneOn?: string | undefined;
}

/**
 * El formulario con lo tecleado encima de lo propuesto; con `vaccination`, edita y no propone nada. Las
 * pautas pueden llegar después de abrirse: por eso solo se guarda lo tocado.
 */
export function vaccinationForm({ today, pet, plans, vaccination, planId, doneOn }: FormOptions & { vaccination?: Vaccination | undefined }, typed: Partial<VaccinationDraft> = {}) {
  const base = vaccination ? vaccinationToDraft(vaccination) : newVaccinationDraft(doneOn ?? today, usualVet(pet));
  const asked = plans.find((plan) => plan.id === planId && fits(plan, VACCINATION_KINDS)) ?? null;
  // La pedida se queda aunque se escriba otro nombre (el del producto): si no, su aviso no se cerraría.
  const proposed = vaccination ? null : asked ? asked : matchingPlan(plans, VACCINATION_KINDS, typed.name);
  const carePlanId = typed.carePlanId === undefined ? (vaccination ? base.carePlanId : (proposed?.id ?? null)) : typed.carePlanId;
  const plan = plans.find((item) => item.id === carePlanId) ?? null;
  const draft: VaccinationDraft = { ...base, ...(vaccination ? {} : { name: plan?.name ?? "" }), ...typed, carePlanId };
  return { draft, problem: vaccinationProblem(draft, today), plan, nextDueDate: plan ? nextAfterRecord(plan, draft.administeredOn, draft.validUntilDate, vaccination !== undefined) : null };
}
export function useVaccinationForm(options: Parameters<typeof vaccinationForm>[0]) {
  const [typed, setTyped] = useState<Partial<VaccinationDraft>>({});
  return { ...vaccinationForm(options, typed), set: (patch: Partial<VaccinationDraft>) => setTyped((current) => ({ ...current, ...patch })) };
}

// ---------------------------------------------------------------------------------------
// Desparasitación

export interface DewormingDraft extends Shared {
  type: PetDewormingType;
  productName: string;
  form: string;
  /** En la unidad del hogar. */
  weight: string;
  protectedUntilDate: string;
}
export type DewormingProblem = "administeredOn" | "protectedUntilDate" | "weight";

export const newDewormingDraft = (today: PlainDate, contactId: string | null = null, type: PetDewormingType = "INTERNAL"): DewormingDraft => ({ administeredOn: today, type, productName: "", form: "", weight: "", protectedUntilDate: "", contactId, carePlanId: null, notes: "" });
export const dewormingToDraft = (item: Deworming, unit: PetWeightUnit, decimal: string): DewormingDraft => ({
  administeredOn: item.administeredOn,
  type: isKnownValue(PET_DEWORMING_TYPES, item.type) ? item.type : "INTERNAL",
  productName: item.productName ?? "",
  form: item.form ?? "",
  weight: weightText(item.weightGrams, unit, decimal),
  protectedUntilDate: item.protectedUntilDate ?? "",
  contactId: item.contactId,
  carePlanId: item.carePlanId,
  notes: item.notes ?? "",
});

export function dewormingProblem(draft: DewormingDraft, unit: PetWeightUnit, today: PlainDate): DewormingProblem | null {
  if (!isDoneDay(draft.administeredOn, today)) return "administeredOn";
  if (!isDeadline(draft.protectedUntilDate, draft.administeredOn)) return "protectedUntilDate";
  return draft.weight.trim() === "" || parseWeight(draft.weight, unit) !== null ? null : "weight";
}

const dewormingFields = (draft: DewormingDraft, unit: PetWeightUnit) => ({
  type: draft.type,
  administeredOn: draft.administeredOn,
  productName: textOrNull(draft.productName),
  form: textOrNull(draft.form),
  weightGrams: parseWeight(draft.weight, unit),
  protectedUntilDate: draft.protectedUntilDate || null,
  contactId: draft.contactId,
  carePlanId: draft.carePlanId,
  notes: textOrNull(draft.notes),
});
export const dewormingCreateInput = (draft: DewormingDraft, petId: string, unit: PetWeightUnit): CreateDewormingInput => ({ ...presentValues(dewormingFields(draft, unit)), petId, type: draft.type });
export function dewormingUpdateInput(draft: DewormingDraft, saved: Deworming, unit: PetWeightUnit): UpdateDewormingInput {
  const before = dewormingToDraft(saved, unit, ".");
  const changes: UpdateDewormingInput = changedValues(dewormingFields(draft, unit), dewormingFields(before, unit));
  return changes;
}

/** Con `deworming`, edita y no propone nada; de la pauta desde la que se abre sale también el tipo. */
export function dewormingForm({ today, pet, plans, unit, decimal, deworming, planId, doneOn }: FormOptions & { unit: PetWeightUnit; decimal: string; deworming?: Deworming | undefined }, typed: Partial<DewormingDraft> = {}) {
  const asked = plans.find((plan) => plan.id === planId) ?? null;
  const base = deworming ? dewormingToDraft(deworming, unit, decimal) : newDewormingDraft(doneOn ?? today, usualVet(pet), asked?.kind === "DEWORMING_EXTERNAL" ? "EXTERNAL" : "INTERNAL");
  const planKinds = dewormingPlanKinds(typed.type ?? base.type);
  const proposed = deworming ? null : asked && fits(asked, planKinds) ? asked : matchingPlan(plans, planKinds);
  const carePlanId = typed.carePlanId === undefined ? (deworming ? base.carePlanId : (proposed?.id ?? null)) : typed.carePlanId;
  const chosen = plans.find((item) => item.id === carePlanId) ?? null;
  // Al cambiar el tipo de una ya guardada, su pauta puede dejar de valer.
  const plan = chosen && fits(chosen, planKinds) ? chosen : null;
  const draft: DewormingDraft = { ...base, ...typed, carePlanId: chosen && !plan ? null : carePlanId };
  return { draft, planKinds, problem: dewormingProblem(draft, unit, today), plan, nextDueDate: plan ? nextAfterRecord(plan, draft.administeredOn, draft.protectedUntilDate, deworming !== undefined) : null };
}
/** Cambiar el tipo vuelve a proponer la pauta: la elegida era de otro. */
export const typeDeworming = ({ carePlanId, ...rest }: Partial<DewormingDraft>, patch: Partial<DewormingDraft>): Partial<DewormingDraft> => ({ ...rest, ...(patch.type === undefined && carePlanId !== undefined ? { carePlanId } : {}), ...patch });
export function useDewormingForm(options: Parameters<typeof dewormingForm>[0]) {
  const [typed, setTyped] = useState<Partial<DewormingDraft>>({});
  return { ...dewormingForm(options, typed), set: (patch: Partial<DewormingDraft>) => setTyped((current) => typeDeworming(current, patch)) };
}
