import type { ContactKind } from "@fogarr/core/kernel";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { ContractDetails, MaintenanceContractKind } from "./types";

// Contratos y suministros (docs/spec/06-mantenimiento.md, apartado 4.7).

/** «Vence pronto» en la lista y en el inicio (RF-MAN-46 e). */
export const CONTRACT_SOON_DAYS = 60;

type DetailField = keyof ContractDetails;
const ENERGY: readonly DetailField[] = ["cups", "contractedPowerW", "tariff"];
const FIELDS: Partial<Record<MaintenanceContractKind, readonly DetailField[]>> = {
  ELECTRICITY: ENERGY,
  GAS: ENERGY,
  WATER: ["tariff"],
  INTERNET: ["tariff"],
  HOME_INSURANCE: ["insuredBuildingCents", "insuredContentsCents", "assistancePhone"],
  ALARM: ["assistancePhone"],
  SERVICE_CONTRACT: ["assistancePhone"],
};
/** Campos de `details` que tiene cada tipo, en el orden del formulario (RF-MAN-45 c). */
export const contractDetailFields = (kind: string): readonly DetailField[] => FIELDS[kind as MaintenanceContractKind] ?? [];

const CONTACTS: Record<MaintenanceContractKind, readonly ContactKind[]> = {
  ELECTRICITY: ["utility"],
  GAS: ["utility"],
  WATER: ["utility"],
  INTERNET: ["utility"],
  HOME_INSURANCE: ["insurer"],
  ALARM: ["utility"],
  COMMUNITY_FEES: ["administrative"],
  SERVICE_CONTRACT: ["applianceService", "hvac"],
  TAX: ["administrative"],
  OTHER: [],
};
/** Tipos de contacto que se proponen primero (RF-MAN-43 a). */
export const contractContactKinds = (kind: string): readonly ContactKind[] => CONTACTS[kind as MaintenanceContractKind] ?? [];
export const CONTRACT_ICONS: Record<MaintenanceContractKind, string> = {
  ELECTRICITY: "Zap",
  GAS: "Flame",
  WATER: "Droplets",
  INTERNET: "Router",
  HOME_INSURANCE: "House",
  ALARM: "Bell",
  COMMUNITY_FEES: "House",
  SERVICE_CONTRACT: "Wrench",
  TAX: "FileText",
  OTHER: "FileText",
};

/** Último día para cancelar o renegociar. */
export const cancelByDate = (contract: { renewalDate: PlainDate | null; noticeDays: number }): PlainDate | null =>
  contract.renewalDate === null ? null : addToPlainDate(contract.renewalDate, { days: -contract.noticeDays });

/** Un periodo más, desde la renovación actual (un 31 cae al último día del mes que no lo tiene). */
export const nextRenewalDate = (renewalDate: PlainDate, termMonths: number): PlainDate => addToPlainDate(renewalDate, { months: termMonths });

/** Activo y con la renovación pasada o cerca. */
export const contractExpiresSoon = (contract: { status: string; renewalDate: PlainDate | null }, today: PlainDate): boolean =>
  contract.status === "ACTIVE" && contract.renewalDate !== null && contract.renewalDate <= addToPlainDate(today, { days: CONTRACT_SOON_DAYS });

export const CONTRACT_RENEWAL_REMINDER = { kind: "maintenance.contract.renewal", dedupeKey: (id: string) => `maintenance:contract:${id}:renewal` } as const;
export const CONTRACT_COMMITMENT_REMINDER = { kind: "maintenance.contract.commitment", dedupeKey: (id: string) => `maintenance:contract:${id}:commitment`, leadTimes: [10_080] } as const;
