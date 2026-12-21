import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { CostInput } from "@fogarr/module-maintenance/domain/types";
import { contractDetailFields } from "@fogarr/module-maintenance/domain/contracts";
import {
  CONSUMPTION_UNITS,
  contractDetailsSchema,
  MAINTENANCE_BILLING_PERIODS,
  MAINTENANCE_CONTRACT_KINDS,
  type Bill,
  type ConsumptionUnit,
  type Contract,
  type ContractDetails,
  type CreateBillInput,
  type CreateContractInput,
  type MaintenanceBillingPeriod,
  type MaintenanceContractKind,
  type UpdateBillInput,
  type UpdateContractInput,
} from "@fogarr/module-maintenance/domain/types";
import { centsText, parseCents, parseThousandths, thousandthsText } from "./numbers";
import { changedFields, wholeNumber } from "./task-draft";

// Formularios de un contrato y de sus recibos: del borrador a la entrada de la API.

/** Valor de «otra persona» en el desplegable del titular. */
export const OTHER_HOLDER = "other";

export interface ContractDraft {
  kind: MaintenanceContractKind;
  name: string;
  propertyId: string;
  contactId: string | null;
  contractNumber: string;
  /** Miembro, `OTHER_HOLDER` (con `holderName`) o vacío. */
  holder: string;
  holderName: string;
  startDate: string;
  renewalDate: string;
  autoRenews: boolean;
  termMonths: string;
  noticeDays: string;
  commitmentEndDate: string;
  billingPeriod: MaintenanceBillingPeriod | "";
  amountText: string;
  coveredAssetId: string;
  /** Todos los campos por tipo, como texto; solo se envían los del tipo elegido. */
  details: Record<keyof ContractDetails, string>;
  notes: string;
}

const NO_DETAILS: ContractDraft["details"] = { cups: "", contractedPowerW: "", tariff: "", insuredBuildingCents: "", insuredContentsCents: "", assistancePhone: "" };

export const newContractDraft = (preset: { propertyId?: string | undefined } = {}): ContractDraft => ({
  kind: "ELECTRICITY",
  name: "",
  propertyId: preset.propertyId ?? "",
  contactId: null,
  contractNumber: "",
  holder: "",
  holderName: "",
  startDate: "",
  renewalDate: "",
  autoRenews: true,
  termMonths: "12",
  noticeDays: "0",
  commitmentEndDate: "",
  billingPeriod: "",
  amountText: "",
  coveredAssetId: "",
  details: NO_DETAILS,
  notes: "",
});

export function contractToDraft(contract: Contract, decimal: string): ContractDraft {
  const { details } = contract;
  return {
    kind: MAINTENANCE_CONTRACT_KINDS.find((kind) => kind === contract.kind) ?? "OTHER",
    name: contract.name,
    propertyId: contract.propertyId,
    contactId: contract.contactId,
    contractNumber: contract.contractNumber ?? "",
    holder: contract.holderMemberId ?? (contract.holderName ? OTHER_HOLDER : ""),
    holderName: contract.holderName ?? "",
    startDate: contract.startDate ?? "",
    renewalDate: contract.renewalDate ?? "",
    autoRenews: contract.autoRenews,
    termMonths: String(contract.termMonths),
    noticeDays: String(contract.noticeDays),
    commitmentEndDate: contract.commitmentEndDate ?? "",
    billingPeriod: MAINTENANCE_BILLING_PERIODS.find((period) => period === contract.billingPeriod) ?? "",
    amountText: centsText(contract.amountCents, decimal),
    coveredAssetId: contract.coveredAssetId ?? "",
    details: {
      cups: details.cups ?? "",
      contractedPowerW: thousandthsText(details.contractedPowerW, decimal),
      tariff: details.tariff ?? "",
      insuredBuildingCents: centsText(details.insuredBuildingCents, decimal),
      insuredContentsCents: centsText(details.insuredContentsCents, decimal),
      assistancePhone: details.assistancePhone ?? "",
    },
    notes: contract.notes ?? "",
  };
}

const MAX_INSURED_CENTS = 1_000_000_000_000;
const MAX_POWER_W = 10_000_000;

/** `details` del tipo elegido; `null` en el campo que no vale. Los vacíos no se envían. */
function detailValues(draft: ContractDraft): Array<[keyof ContractDetails, string | number | null]> {
  return contractDetailFields(draft.kind).flatMap((field): Array<[keyof ContractDetails, string | number | null]> => {
    const typed = draft.details[field].trim();
    if (typed === "") return [];
    // La potencia se teclea en kW, con decimales, y se guarda en vatios.
    if (field === "contractedPowerW") return [[field, parseThousandths(typed, MAX_POWER_W)]];
    if (field === "insuredBuildingCents" || field === "insuredContentsCents") return [[field, parseCents(typed, MAX_INSURED_CENTS)]];
    // El CUPS suele venir en grupos separados por espacios.
    return [[field, field === "cups" ? typed.replace(/\s+/g, "").toUpperCase() : typed]];
  });
}
const draftDetails = (draft: ContractDraft): ContractDetails => Object.fromEntries(detailValues(draft)) as ContractDetails;

export type ContractDraftError = "name" | "holderName" | "startDate" | "renewalDate" | "commitmentEndDate" | "termMonths" | "noticeDays" | "amount" | keyof ContractDetails;

const optionalDate = (value: string) => value === "" || isPlainDate(value);

export function contractDraftError(draft: ContractDraft): ContractDraftError | null {
  if (draft.name.trim() === "") return "name";
  if (draft.holder === OTHER_HOLDER && draft.holderName.trim() === "") return "holderName";
  for (const field of ["startDate", "renewalDate", "commitmentEndDate"] as const) if (!optionalDate(draft[field])) return field;
  // Sin renovación, la duración y el preaviso no están en pantalla.
  if (draft.renewalDate !== "" && wholeNumber(draft.termMonths, 1, 600) === null) return "termMonths";
  if (draft.renewalDate !== "" && wholeNumber(draft.noticeDays, 0, 366) === null) return "noticeDays";
  if (draft.amountText.trim() !== "" && parseCents(draft.amountText) === null) return "amount";
  for (const [field, value] of detailValues(draft)) if (value === null || !contractDetailsSchema.shape[field].safeParse(value).success) return field;
  return null;
}

/** `withCosts`: sin permiso para ver importes no se envía el importe, que el servidor rechazaría. */
function fields(draft: ContractDraft, withCosts: boolean) {
  return {
    kind: draft.kind,
    name: draft.name.trim(),
    ...(draft.propertyId ? { propertyId: draft.propertyId } : {}),
    contactId: draft.contactId,
    contractNumber: draft.contractNumber.trim() || null,
    holderMemberId: draft.holder === "" || draft.holder === OTHER_HOLDER ? null : draft.holder,
    holderName: draft.holder === OTHER_HOLDER ? draft.holderName.trim() : null,
    startDate: draft.startDate || null,
    renewalDate: draft.renewalDate || null,
    autoRenews: draft.autoRenews,
    // Ocultos y mal escritos (sin renovación), los de partida: no cuentan hasta que haya fecha.
    termMonths: wholeNumber(draft.termMonths, 1, 600) ?? 12,
    noticeDays: wholeNumber(draft.noticeDays, 0, 366) ?? 0,
    commitmentEndDate: draft.commitmentEndDate || null,
    billingPeriod: draft.billingPeriod || null,
    ...(withCosts ? { amountCents: draft.amountText.trim() === "" ? null : parseCents(draft.amountText) } : {}),
    coveredAssetId: draft.coveredAssetId || null,
    details: draftDetails(draft),
    notes: draft.notes.trim() || null,
  };
}

export const contractCreateInput = (draft: ContractDraft, withCosts: boolean): CreateContractInput => fields(draft, withCosts);

/** Solo lo que cambia; el titular va siempre entero: un miembro o un texto, no los dos. */
export function contractUpdateInput(draft: ContractDraft, original: ContractDraft, withCosts: boolean): UpdateContractInput {
  const next = fields(draft, withCosts);
  const changes: UpdateContractInput = changedFields(next, fields(original, withCosts));
  if (changes.holderMemberId !== undefined || changes.holderName !== undefined) {
    changes.holderMemberId = next.holderMemberId;
    changes.holderName = next.holderName;
  }
  return changes;
}

// ---------------------------------------------------------------------------------------
// Recibos (RF-MAN-47). El importe, la fecha y el pagador los lleva `<CostField>`.

export interface BillDraft {
  periodStart: string;
  periodEnd: string;
  consumption: string;
  unit: ConsumptionUnit;
  notes: string;
}

/** Unidad con la que se mide lo que factura cada tipo; la del último recibo, si lo hay. */
export const consumptionUnitFor = (contract: Pick<Contract, "kind" | "recentBills">): ConsumptionUnit => {
  const last = contract.recentBills.find((bill) => bill.consumptionUnit !== null)?.consumptionUnit;
  return CONSUMPTION_UNITS.find((unit) => unit === last) ?? (contract.kind === "WATER" ? "m3" : "kWh");
};

export const newBillDraft = (unit: ConsumptionUnit): BillDraft => ({ periodStart: "", periodEnd: "", consumption: "", unit, notes: "" });
export const billToDraft = (bill: Bill, unit: ConsumptionUnit, decimal: string): BillDraft => ({
  periodStart: bill.periodStart ?? "",
  periodEnd: bill.periodEnd ?? "",
  consumption: thousandthsText(bill.consumptionMilli, decimal),
  unit: CONSUMPTION_UNITS.find((value) => value === bill.consumptionUnit) ?? unit,
  notes: bill.notes ?? "",
});

export type BillDraftError = "period" | "consumption";

export function billDraftError(draft: BillDraft): BillDraftError | null {
  if (!optionalDate(draft.periodStart) || !optionalDate(draft.periodEnd) || (draft.periodStart !== "" && draft.periodEnd !== "" && draft.periodEnd < draft.periodStart)) return "period";
  return draft.consumption.trim() !== "" && parseThousandths(draft.consumption) === null ? "consumption" : null;
}

function billFields(draft: BillDraft) {
  const consumptionMilli = draft.consumption.trim() === "" ? null : parseThousandths(draft.consumption);
  return {
    periodStart: draft.periodStart || null,
    periodEnd: draft.periodEnd || null,
    consumptionMilli,
    // Sin consumo no hay unidad.
    consumptionUnit: consumptionMilli === null ? null : draft.unit,
    notes: draft.notes.trim() || null,
  };
}

type BillCost = Required<Pick<CostInput, "amountCents">> & { date: PlainDate; paidByMemberId: string; createExpense: boolean | undefined };

export function billCreateInput(draft: BillDraft, cost: BillCost): CreateBillInput {
  const filled = Object.fromEntries(Object.entries(billFields(draft)).filter(([, value]) => value !== null));
  return { issuedOn: cost.date, amountCents: cost.amountCents, paidByMemberId: cost.paidByMemberId, createExpense: cost.createExpense === true, ...filled };
}

/** Solo lo que cambia: reenviar el importe igual tocaría su gasto sin necesidad. */
export function billUpdateInput(draft: BillDraft, original: BillDraft, cost: BillCost, saved: { amountCents: number | null; date: string; paidByMemberId: string | null }): UpdateBillInput {
  const changes: UpdateBillInput = changedFields(billFields(draft), billFields(original));
  if (changes.consumptionMilli !== undefined || changes.consumptionUnit !== undefined) Object.assign(changes, { consumptionMilli: billFields(draft).consumptionMilli, consumptionUnit: billFields(draft).consumptionUnit });
  return {
    ...changes,
    ...(cost.date === saved.date ? {} : { issuedOn: cost.date }),
    ...(cost.amountCents === saved.amountCents ? {} : { amountCents: cost.amountCents }),
    ...(cost.paidByMemberId === saved.paidByMemberId ? {} : { paidByMemberId: cost.paidByMemberId }),
    ...(cost.createExpense ? { createExpense: true } : {}),
  };
}
