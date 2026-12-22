import { changedFields, costInput, isAmountText } from "@fogarr/module-vehicles/client/use-service-record-form";
import type { PolicyDetail } from "@fogarr/module-vehicles/contract";
import { daysBetween } from "@fogarr/module-vehicles/domain/odometer-rules";
import { VEHICLE_INSURANCE_COVERAGES, VEHICLE_PAYMENT_FREQUENCIES, type CostOptions, type CreatePolicyInput, type InsurancePolicy, type UpdatePolicyInput, type VehicleInsuranceCoverage, type VehiclePaymentFrequency } from "@fogarr/module-vehicles/domain/types";
import { addToPlainDate, isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { centsText, parseCents } from "./numbers";

// Formulario de una póliza (RF-VEH-23) y de su renovación (RF-VEH-24).

export interface PolicyDraft {
  insurerContactId: string | null;
  policyNumber: string;
  coverage: VehicleInsuranceCoverage;
  excess: string;
  startDate: string;
  /** Último día de cobertura. */
  endDate: string;
  /** Prima de todo el periodo. */
  amount: string;
  /** Cuándo se paga: la fecha del gasto, aunque la póliza empiece después. Solo cuenta con prima. */
  paidOn: string;
  paymentFrequency: VehiclePaymentFrequency;
  autoRenews: boolean;
  policyholderMemberId: string | null;
  assistanceContactId: string | null;
  notes: string;
}

/** Un año justo, contando el primer día. */
export const yearFrom = (startDate: string): string => (isPlainDate(startDate) ? addToPlainDate(addToPlainDate(startDate, { years: 1 }), { days: -1 }) : "");

/** El periodo siguiente: empieza al día siguiente y dura lo mismo, en meses si eran meses justos (RF-VEH-24 a). */
export function nextPeriod({ startDate, endDate }: { startDate: PlainDate; endDate: PlainDate }): { startDate: PlainDate; endDate: PlainDate } {
  const start = addToPlainDate(endDate, { days: 1 });
  const days = daysBetween(startDate, start);
  const months = Math.round(days / 30.4375);
  const isWholeMonths = months > 0 && addToPlainDate(startDate, { months }) === start;
  return { startDate: start, endDate: addToPlainDate(addToPlainDate(start, isWholeMonths ? { months } : { days }), { days: -1 }) };
}

export const newPolicyDraft = (today: PlainDate): PolicyDraft => ({
  insurerContactId: null,
  policyNumber: "",
  coverage: "THIRD_PARTY",
  excess: "",
  startDate: today,
  endDate: yearFrom(today),
  amount: "",
  paidOn: today,
  paymentFrequency: "ANNUAL",
  autoRenews: true,
  policyholderMemberId: null,
  assistanceContactId: null,
  notes: "",
});

export const policyToDraft = (policy: InsurancePolicy, decimal: string, today: PlainDate): PolicyDraft => ({
  insurerContactId: policy.insurerContactId,
  policyNumber: policy.policyNumber ?? "",
  coverage: isKnownValue(VEHICLE_INSURANCE_COVERAGES, policy.coverage) ? policy.coverage : "OTHER",
  excess: centsText(policy.excessCents, decimal),
  startDate: policy.startDate,
  endDate: policy.endDate,
  amount: centsText(policy.amountCents, decimal),
  paidOn: policy.paidOn ?? today,
  paymentFrequency: isKnownValue(VEHICLE_PAYMENT_FREQUENCIES, policy.paymentFrequency) ? policy.paymentFrequency : "ANNUAL",
  autoRenews: policy.autoRenews,
  policyholderMemberId: policy.policyholderMemberId,
  assistanceContactId: policy.assistanceContactId,
  notes: policy.notes ?? "",
});

/** Todo se copia salvo la prima, que hay que escribir, y su fecha de pago, que es hoy. */
export const renewalDraft = (policy: InsurancePolicy, decimal: string, today: PlainDate): PolicyDraft => ({ ...policyToDraft(policy, decimal, today), ...nextPeriod(policy), amount: "", paidOn: today });

export type PolicyProblem = "insurer" | "startDate" | "endDate" | "excess" | "amount" | "paidOn";

/** `needsInsurer`: obligatoria al crear; una guardada puede haberla perdido con su contacto. */
export function policyProblem(draft: PolicyDraft, needsInsurer: boolean, today: PlainDate, savedPaidOn?: string | null): PolicyProblem | null {
  if (needsInsurer && draft.insurerContactId === null) return "insurer";
  if (!isPlainDate(draft.startDate)) return "startDate";
  if (!isPlainDate(draft.endDate) || draft.endDate < draft.startDate) return "endDate";
  if (!isAmountText(draft.excess)) return "excess";
  if (!isAmountText(draft.amount)) return "amount";
  if (draft.amount.trim() === "" || draft.paidOn === savedPaidOn) return null;
  return isPlainDate(draft.paidOn) && draft.paidOn <= today ? null : "paidOn";
}

const fields = (draft: PolicyDraft) => ({
  policyNumber: draft.policyNumber.trim() || null,
  coverage: draft.coverage,
  excessCents: draft.excess.trim() === "" ? null : parseCents(draft.excess),
  startDate: draft.startDate,
  endDate: draft.endDate,
  ...(draft.amount.trim() === "" ? {} : { paidOn: draft.paidOn }),
  paymentFrequency: draft.paymentFrequency,
  autoRenews: draft.autoRenews,
  policyholderMemberId: draft.policyholderMemberId,
  assistanceContactId: draft.assistanceContactId,
  notes: draft.notes.trim() || null,
});

/** Vale para el alta y para la renovación: se envía lo que se ve, también las fechas propuestas. */
export const policyCreateInput = (draft: PolicyDraft, insurerContactId: string, cost?: CostOptions): CreatePolicyInput => ({ insurerContactId, ...fields(draft), ...costInput(draft.amount, cost) });

/** Solo lo que cambia. */
export function policyUpdateInput(draft: PolicyDraft, policy: PolicyDetail, decimal: string, today: PlainDate, cost?: CostOptions): UpdatePolicyInput {
  const original = policyToDraft(policy, decimal, today);
  return {
    ...changedFields({ insurerContactId: draft.insurerContactId, ...fields(draft) }, { insurerContactId: original.insurerContactId, ...fields(original) }),
    ...costInput(draft.amount, cost, policy.amountCents),
  };
}
