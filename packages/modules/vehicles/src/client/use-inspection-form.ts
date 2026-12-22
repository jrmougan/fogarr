import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import type { InspectionDetail } from "../contract/schemas";
import { countryProfile } from "../domain/country-profiles/index";
import { isFavorable, recheckDeadline } from "../domain/obligations";
import { VEHICLE_INSPECTION_RESULTS, type CostOptions, type CreateInspectionInput, type Inspection, type UpdateInspectionInput, type VehicleDetail, type VehicleInspectionResult } from "../domain/types";
import { centsText, parseKm } from "./number-text";
import { changedFields, costInput, isAmountText, isKmText, kmText } from "./use-service-record-form";

// Formulario de una inspección técnica (RF-VEH-21 y RF-VEH-22) sin interfaz, común a la web y la
// aplicación. Propone hasta cuándo vale, o el plazo para repetirla, según el perfil de país.

export interface InspectionDraft {
  inspectionDate: string;
  result: VehicleInspectionResult;
  /** Solo cuenta si es favorable. */
  validUntilDate: string;
  /** Solo cuenta si no lo es. */
  recheckByDate: string;
  stationContactId: string | null;
  reportNumber: string;
  odometer: string;
  defects: string;
  /** Vacío: sin coste. */
  amount: string;
}

type VehicleFacts = Pick<VehicleDetail, "type" | "firstRegistrationDate" | "nextInspectionDate"> & { pendingRecheck?: Pick<Inspection, "inspectionDate" | "recheckByDate"> | null };

/** «Válida hasta» y plazo para repetirla que propone el perfil; vacío si no hay regla o faltan datos. */
export function proposedDates(profile: string, vehicle: VehicleFacts, inspectionDate: string, today: PlainDate): { validUntilDate: string; recheckByDate: string } {
  if (!isPlainDate(inspectionDate)) return { validUntilDate: "", recheckByDate: "" };
  const rules = countryProfile(profile);
  const validUntil = rules.suggestInspection({ type: vehicle.type, firstRegistrationDate: vehicle.firstRegistrationDate, lastInspectionDate: inspectionDate, previousValidUntil: vehicle.nextInspectionDate, today });
  const pending = vehicle.pendingRecheck && vehicle.pendingRecheck.inspectionDate <= inspectionDate ? vehicle.pendingRecheck.recheckByDate : null;
  return {
    // Apuntada antes de la primera matriculación, la propuesta podría no ser posterior: no se propone.
    validUntilDate: validUntil !== null && validUntil > inspectionDate ? validUntil : "",
    recheckByDate: rules.recheckMonths === null ? "" : recheckDeadline(inspectionDate, rules.recheckMonths, pending),
  };
}

export const inspectionToDraft = (inspection: InspectionDetail, decimal = ","): InspectionDraft => ({
  inspectionDate: inspection.inspectionDate,
  result: isKnownValue(VEHICLE_INSPECTION_RESULTS, inspection.result) ? inspection.result : "FAVORABLE",
  validUntilDate: inspection.validUntilDate ?? "",
  recheckByDate: inspection.recheckByDate ?? "",
  stationContactId: inspection.stationContactId,
  reportNumber: inspection.reportNumber ?? "",
  odometer: kmText(inspection.odometerKm),
  defects: inspection.defects ?? "",
  amount: centsText(inspection.amountCents, decimal),
});

export const newInspectionDraft = (today: PlainDate): InspectionDraft => ({
  inspectionDate: today,
  result: "FAVORABLE",
  validUntilDate: "",
  recheckByDate: "",
  stationContactId: null,
  reportNumber: "",
  odometer: "",
  defects: "",
  amount: "",
});

export type InspectionProblem = "inspectionDate" | "validUntilDate" | "recheckByDate" | "odometer" | "amount";

export function inspectionProblem(draft: InspectionDraft, today: PlainDate): InspectionProblem | null {
  if (!isPlainDate(draft.inspectionDate) || draft.inspectionDate > today) return "inspectionDate";
  const deadline = isFavorable(draft.result) ? "validUntilDate" : "recheckByDate";
  const date = draft[deadline];
  if (date !== "" && (!isPlainDate(date) || date <= draft.inspectionDate)) return deadline;
  if (!isKmText(draft.odometer)) return "odometer";
  return isAmountText(draft.amount) ? null : "amount";
}

const fields = (draft: InspectionDraft) => {
  const favorable = isFavorable(draft.result);
  return {
    inspectionDate: draft.inspectionDate,
    result: draft.result,
    // Vacío va como `null`: se ha visto la propuesta y se ha quitado.
    validUntilDate: favorable ? draft.validUntilDate || null : null,
    recheckByDate: favorable ? null : draft.recheckByDate || null,
    stationContactId: draft.stationContactId,
    reportNumber: draft.reportNumber.trim() || null,
    odometerKm: parseKm(draft.odometer),
    defects: draft.defects.trim() || null,
  };
};

export const inspectionCreateInput = (draft: InspectionDraft, cost?: CostOptions): CreateInspectionInput => ({ ...fields(draft), ...costInput(draft.amount, cost) });

/** Solo lo que cambia. */
export const inspectionUpdateInput = (draft: InspectionDraft, inspection: InspectionDetail, cost?: CostOptions): UpdateInspectionInput => ({
  ...changedFields(fields(draft), fields(inspectionToDraft(inspection))),
  ...costInput(draft.amount, cost, inspection.amountCents),
});

export interface InspectionForm {
  /** Con la fecha propuesta puesta mientras no se escriba otra. */
  draft: InspectionDraft;
  set(patch: Partial<InspectionDraft>): void;
  isFavorable: boolean;
  /** La fecha que se ve es la propuesta, no una escrita. */
  isProposed: boolean;
  problem: InspectionProblem | null;
}

/** Con `inspection`, edita: lo guardado no se propone de nuevo. */
export function useInspectionForm({ today, profile, vehicle, inspection, decimal }: { today: PlainDate; profile: string; vehicle: VehicleFacts; inspection?: InspectionDetail | undefined; decimal?: string | undefined }): InspectionForm {
  const [typed, setTyped] = useState(() => (inspection ? inspectionToDraft(inspection, decimal) : newInspectionDraft(today)));
  const [touched, setTouched] = useState(() => ({ validUntilDate: inspection !== undefined && isFavorable(inspection.result), recheckByDate: inspection !== undefined && !isFavorable(inspection.result) }));
  // Al editar, la próxima fecha de la ficha es la que dio ESTA inspección, no la que vencía.
  const proposed = proposedDates(profile, inspection ? { ...vehicle, nextInspectionDate: null, pendingRecheck: null } : vehicle, typed.inspectionDate, today);
  const draft: InspectionDraft = {
    ...typed,
    ...(touched.validUntilDate ? {} : { validUntilDate: proposed.validUntilDate }),
    ...(touched.recheckByDate ? {} : { recheckByDate: proposed.recheckByDate }),
  };
  const favorable = isFavorable(draft.result);
  const deadline = favorable ? "validUntilDate" : "recheckByDate";
  return {
    draft,
    set: (patch) => {
      setTouched((current) => ({ validUntilDate: current.validUntilDate || patch.validUntilDate !== undefined, recheckByDate: current.recheckByDate || patch.recheckByDate !== undefined }));
      setTyped((current) => ({ ...current, ...patch }));
    },
    isFavorable: favorable,
    isProposed: !touched[deadline] && draft[deadline] !== "",
    problem: inspectionProblem(draft, today),
  };
}
