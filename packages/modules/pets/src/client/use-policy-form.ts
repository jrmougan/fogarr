import { useState } from "react";
import { addToPlainDate, isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { PET_INSURANCE_TYPES, PET_PAYMENT_FREQUENCIES, type PetInsuranceType, type PetPaymentFrequency } from "../domain/enums";
import type { CreateInsurancePolicyInput, InsurancePolicy, UpdateInsurancePolicyInput } from "../domain/types";
import { amountText, parseAmount } from "./amount-text";
import { changedValues, presentValues, textOrNull } from "./form-values";

// Formulario de una póliza (RF-MAS-70) sin interfaz, común a la web y la aplicación.

export interface PolicyDraft {
  insurerName: string;
  insurerContactId: string | null;
  policyNumber: string;
  type: PetInsuranceType;
  petIds: readonly string[];
  startDate: string;
  renewalDate: string;
  /** Importe de cada pago. */
  premium: string;
  paymentFrequency: PetPaymentFrequency | "";
  coverageLimit: string;
  deductible: string;
  claimsPhone: string;
  autoRenews: boolean;
  /** «Vencida» la decide el servidor por la fecha; aquí solo se cancela o se recupera. */
  cancelled: boolean;
  notes: string;
}
export type PolicyProblem = "insurerName" | "petIds" | "startDate" | "renewalDate" | "premium" | "coverageLimit" | "deductible";

const newPolicyDraft = (petIds: readonly string[]): PolicyDraft => ({
  insurerName: "",
  insurerContactId: null,
  policyNumber: "",
  type: "LIABILITY",
  petIds,
  startDate: "",
  renewalDate: "",
  premium: "",
  paymentFrequency: "",
  coverageLimit: "",
  deductible: "",
  claimsPhone: "",
  autoRenews: true,
  cancelled: false,
  notes: "",
});
const policyToDraft = (policy: InsurancePolicy, decimal: string): PolicyDraft => ({
  insurerName: policy.insurerName,
  insurerContactId: policy.insurerContactId,
  policyNumber: policy.policyNumber ?? "",
  type: isKnownValue(PET_INSURANCE_TYPES, policy.type) ? policy.type : "OTHER",
  petIds: policy.pets.map((pet) => pet.id),
  startDate: policy.startDate ?? "",
  renewalDate: policy.renewalDate ?? "",
  premium: amountText(policy.premiumCents, decimal),
  paymentFrequency: policy.paymentFrequency !== null && isKnownValue(PET_PAYMENT_FREQUENCIES, policy.paymentFrequency) ? policy.paymentFrequency : "",
  coverageLimit: amountText(policy.coverageLimitCents, decimal),
  deductible: amountText(policy.deductibleCents, decimal),
  claimsPhone: policy.claimsPhone ?? "",
  autoRenews: policy.autoRenews,
  cancelled: policy.status === "CANCELLED",
  notes: policy.notes ?? "",
});

const isAmount = (text: string) => text.trim() === "" || parseAmount(text) !== null;

export function policyProblem(draft: PolicyDraft): PolicyProblem | null {
  if (draft.insurerName.trim() === "") return "insurerName";
  if (draft.petIds.length === 0) return "petIds";
  if (draft.startDate !== "" && !isPlainDate(draft.startDate)) return "startDate";
  if (draft.renewalDate !== "" && (!isPlainDate(draft.renewalDate) || (draft.startDate !== "" && draft.renewalDate < draft.startDate))) return "renewalDate";
  for (const field of ["premium", "coverageLimit", "deductible"] as const) if (!isAmount(draft[field])) return field;
  return null;
}

const fields = (draft: PolicyDraft) => ({
  insurerName: draft.insurerName.trim(),
  insurerContactId: draft.insurerContactId,
  policyNumber: textOrNull(draft.policyNumber),
  type: draft.type,
  petIds: [...draft.petIds].sort(),
  startDate: draft.startDate || null,
  renewalDate: draft.renewalDate || null,
  premiumCents: parseAmount(draft.premium),
  paymentFrequency: draft.paymentFrequency || null,
  coverageLimitCents: parseAmount(draft.coverageLimit),
  deductibleCents: parseAmount(draft.deductible),
  claimsPhone: textOrNull(draft.claimsPhone),
  autoRenews: draft.autoRenews,
  notes: textOrNull(draft.notes),
});

export function policyCreateInput(draft: PolicyDraft): CreateInsurancePolicyInput {
  const all = fields(draft);
  return { ...presentValues(all), insurerName: all.insurerName, type: all.type, petIds: all.petIds };
}

/** Solo lo que cambia. */
export function policyUpdateInput(draft: PolicyDraft, policy: InsurancePolicy, decimal: string): UpdateInsurancePolicyInput {
  const saved = policyToDraft(policy, decimal);
  return { ...changedValues(fields(draft), fields(saved)), ...(draft.cancelled === saved.cancelled ? {} : { status: draft.cancelled ? ("CANCELLED" as const) : ("ACTIVE" as const) }) };
}

/** La fecha que propone «Renovada»: un año más que la que tenía. */
export const nextRenewal = (policy: Pick<InsurancePolicy, "renewalDate">): PlainDate | "" => (policy.renewalDate !== null && isPlainDate(policy.renewalDate) ? addToPlainDate(policy.renewalDate, { years: 1 }) : "");

/** `petIds`: las que se marcan al empezar un alta. */
export function usePolicyForm({ policy, petIds, decimal }: { policy?: InsurancePolicy | undefined; petIds: readonly string[]; decimal: string }) {
  const [typed, setTyped] = useState<Partial<PolicyDraft>>({});
  const draft: PolicyDraft = { ...(policy ? policyToDraft(policy, decimal) : newPolicyDraft(petIds)), ...typed };
  return { draft, problem: policyProblem(draft), set: (patch: Partial<PolicyDraft>) => setTyped((current) => ({ ...current, ...patch })) };
}
