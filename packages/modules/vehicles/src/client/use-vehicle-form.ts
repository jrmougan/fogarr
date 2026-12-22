import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { countryProfile } from "../domain/country-profiles/index";
import { normalizePlate } from "../domain/plate";
import { serviceTemplatesFor, type ServiceTemplate } from "../domain/service-templates";
import {
  MAX_UNIT_PRICE_MILLIS,
  VEHICLE_FUEL_TYPES,
  VEHICLE_OWNERSHIP_KINDS,
  VEHICLE_TYPES,
  type CreateVehicleInput,
  type QuickFacts,
  type UpdateVehicleInput,
  type VehicleDetail,
  type VehicleDriver,
  type VehicleFuelType,
  type VehicleOwnershipKind,
  type VehicleType,
} from "../domain/types";
import { typeDefaults, type VehicleSections } from "../domain/vehicle-type-defaults";
import { isSuspiciousVin, normalizeVin } from "../domain/vin";
import { centsText, parseCents, parseInteger, parseKm, parseThousandths, thousandthsText } from "./number-text";

// Lógica del formulario de la ficha (RF-VEH-01, 02, 20 y 26), sin interfaz: la usan la web y la
// aplicación. Las secciones y el combustible siguen al tipo hasta que se tocan.

export const VEHICLE_SECTION_KEYS = ["tracksOdometer", "tracksEnergy", "hasInspection", "hasInsurance", "hasTax"] as const;
export type VehicleSectionKey = (typeof VEHICLE_SECTION_KEYS)[number];
export const QUICK_FACT_KEYS = ["tyreSizeFront", "tyreSizeRear", "tyrePressureFront", "tyrePressureRear", "oilSpec", "notes"] as const;

/** Campos de texto que se guardan tal cual; vacíos, `null`. */
const TEXT_KEYS = ["make", "model", "trim", "color", "notes"] as const;
const DATE_KEYS = ["firstRegistrationDate", "nextInspectionDate", "purchaseDate", "estimatedValueDate"] as const;

/** Una plantilla de mantenimiento elegida en el alta (RF-VEH-15). Sin tocar un intervalo, vale el de la plantilla. */
export interface PlanChoice {
  title: string;
  intervalKm?: string;
  intervalMonths?: string;
}

export interface VehicleDraft extends Record<(typeof TEXT_KEYS)[number] | (typeof DATE_KEYS)[number], string> {
  type: VehicleType;
  name: string;
  plate: string;
  vin: string;
  /** `null`: el que propone el tipo. */
  fuelType: VehicleFuelType | null;
  sections: Partial<Record<VehicleSectionKey, boolean>>;
  modelYear: string;
  environmentalLabel: string;
  displacementCc: string;
  powerKw: string;
  fiscalHorsepower: string;
  /** En litros. */
  tankCapacity: string;
  /** En kWh. */
  batteryCapacity: string;
  /** Por kWh. */
  homeElectricityPrice: string;
  estimatedAnnualKm: string;
  isInspectionExempt: boolean;
  isTaxExempt: boolean;
  ownershipKind: VehicleOwnershipKind;
  purchasePrice: string;
  purchaseOdometer: string;
  /** Cuánto vale ahora: con el precio de compra da la depreciación (RF-VEH-40). */
  estimatedValue: string;
  quickFacts: Record<(typeof QUICK_FACT_KEYS)[number], string>;
  /** En litros. */
  oilCapacity: string;
  photoAttachmentId: string | null;
  /** Solo en el alta: la lectura de hoy y los conductores. */
  currentOdometer: string;
  drivers: readonly VehicleDriver[];
  /** Solo en el alta: los mantenimientos elegidos, por la clave de su plantilla. */
  plans: Readonly<Record<string, PlanChoice>>;
}
export type VehicleDraftField = Exclude<keyof VehicleDraft, "sections" | "quickFacts" | "drivers" | "plans">;
/** `plans`: un intervalo no vale; `plansOdometer`: van por kilómetros y no se sabe cuántos lleva. */
export type VehicleProblem = VehicleDraftField | "plans" | "plansOdometer";

const EMPTY_FACTS: VehicleDraft["quickFacts"] = { tyreSizeFront: "", tyreSizeRear: "", tyrePressureFront: "", tyrePressureRear: "", oilSpec: "", notes: "" };

export const newVehicleDraft = (type: VehicleType = "CAR"): VehicleDraft => ({
  type,
  name: "",
  plate: "",
  vin: "",
  make: "",
  model: "",
  trim: "",
  color: "",
  notes: "",
  firstRegistrationDate: "",
  nextInspectionDate: "",
  purchaseDate: "",
  estimatedValueDate: "",
  fuelType: null,
  sections: {},
  modelYear: "",
  environmentalLabel: "",
  displacementCc: "",
  powerKw: "",
  fiscalHorsepower: "",
  tankCapacity: "",
  batteryCapacity: "",
  homeElectricityPrice: "",
  estimatedAnnualKm: "",
  isInspectionExempt: false,
  isTaxExempt: false,
  ownershipKind: "OWNED",
  purchasePrice: "",
  purchaseOdometer: "",
  estimatedValue: "",
  quickFacts: EMPTY_FACTS,
  oilCapacity: "",
  photoAttachmentId: null,
  currentOdometer: "",
  drivers: [],
  plans: {},
});

const intText = (value: number | null) => (value === null ? "" : String(value));

export function vehicleToDraft(vehicle: VehicleDetail, decimal: string): VehicleDraft {
  const facts = vehicle.quickFacts;
  return {
    ...newVehicleDraft(VEHICLE_TYPES.find((type) => type === vehicle.type) ?? "OTHER"),
    name: vehicle.name,
    plate: vehicle.plate ?? "",
    vin: vehicle.vin ?? "",
    make: vehicle.make ?? "",
    model: vehicle.model ?? "",
    trim: vehicle.trim ?? "",
    color: vehicle.color ?? "",
    notes: vehicle.notes ?? "",
    firstRegistrationDate: vehicle.firstRegistrationDate ?? "",
    nextInspectionDate: vehicle.nextInspectionDate ?? "",
    purchaseDate: vehicle.purchaseDate ?? "",
    estimatedValueDate: vehicle.estimatedValueDate ?? "",
    fuelType: VEHICLE_FUEL_TYPES.find((fuel) => fuel === vehicle.fuelType) ?? "OTHER",
    sections: Object.fromEntries(VEHICLE_SECTION_KEYS.map((key) => [key, vehicle[key]])),
    modelYear: intText(vehicle.modelYear),
    environmentalLabel: vehicle.environmentalLabel ?? "",
    displacementCc: intText(vehicle.displacementCc),
    powerKw: intText(vehicle.powerKw),
    fiscalHorsepower: vehicle.fiscalHorsepower === null ? "" : centsText(Math.round(vehicle.fiscalHorsepower * 100), decimal),
    tankCapacity: thousandthsText(vehicle.tankCapacityMl, decimal),
    batteryCapacity: thousandthsText(vehicle.batteryCapacityWh, decimal),
    homeElectricityPrice: thousandthsText(vehicle.homeElectricityPriceMillis, decimal),
    estimatedAnnualKm: intText(vehicle.estimatedAnnualKm),
    isInspectionExempt: vehicle.isInspectionExempt,
    isTaxExempt: vehicle.isTaxExempt,
    ownershipKind: VEHICLE_OWNERSHIP_KINDS.find((kind) => kind === vehicle.ownershipKind) ?? "OWNED",
    purchasePrice: centsText(vehicle.purchasePriceCents, decimal),
    purchaseOdometer: intText(vehicle.purchaseOdometerKm),
    estimatedValue: centsText(vehicle.estimatedValueCents, decimal),
    quickFacts: Object.fromEntries(QUICK_FACT_KEYS.map((key) => [key, facts?.[key] ?? ""])) as VehicleDraft["quickFacts"],
    oilCapacity: thousandthsText(facts?.oilCapacityMl, decimal),
    photoAttachmentId: vehicle.photoAttachmentId,
    drivers: vehicle.drivers,
  };
}

/** Secciones que quedan: las tocadas mandan sobre las del tipo (RF-VEH-02 b). */
export const draftSections = (draft: Pick<VehicleDraft, "type" | "sections">): Record<VehicleSectionKey, boolean> => {
  const defaults: VehicleSections = typeDefaults(draft.type);
  return Object.fromEntries(VEHICLE_SECTION_KEYS.map((key) => [key, draft.sections[key] ?? defaults[key]])) as Record<VehicleSectionKey, boolean>;
};
export const draftFuelType = (draft: Pick<VehicleDraft, "type" | "fuelType">): VehicleFuelType => draft.fuelType ?? typeDefaults(draft.type).fuelType;

export interface PlanDraftChoice {
  template: ServiceTemplate;
  selected: boolean;
  intervalKm: string;
  intervalMonths: string;
}
/** Las plantillas de ese vehículo con lo elegido encima: al cambiar de tipo o de energía se ofrecen otras. */
export function draftPlans(draft: Pick<VehicleDraft, "type" | "fuelType" | "sections" | "plans">): PlanDraftChoice[] {
  return serviceTemplatesFor({ type: draft.type, fuelType: draftFuelType(draft), tracksOdometer: draftSections(draft).tracksOdometer }).map((template) => {
    const choice = draft.plans[template.key];
    return { template, selected: choice !== undefined, intervalKm: choice?.intervalKm ?? intText(template.intervalKm), intervalMonths: choice?.intervalMonths ?? intText(template.intervalMonths) };
  });
}

const MAX_INTERVAL_KM = 1_000_000;
/** Los planes elegidos, y si alguno no vale. */
function readPlans(draft: VehicleDraft): { plans: NonNullable<CreateVehicleInput["plans"]>; problem: "plans" | "plansOdometer" | null } {
  const { tracksOdometer } = draftSections(draft);
  let problem: "plans" | "plansOdometer" | null = null;
  const plans = draftPlans(draft).flatMap(({ template, selected, ...texts }) => {
    if (!selected) return [];
    const byKm = tracksOdometer && texts.intervalKm.trim() !== "";
    const intervalKm = byKm ? parseKm(texts.intervalKm, MAX_INTERVAL_KM) || null : null;
    const intervalMonths = parseInteger(texts.intervalMonths, 1, 600);
    if ((byKm && intervalKm === null) || (texts.intervalMonths.trim() !== "" && intervalMonths === null) || (intervalKm === null && intervalMonths === null)) problem = "plans";
    return [{ title: draft.plans[template.key]?.title ?? template.key, intervalKm, intervalMonths }];
  });
  // Un plan por kilómetros cuenta desde los que lleva: sin saberlos, el servidor lo rechaza (RF-VEH-13 b).
  if (problem === null && plans.some((plan) => plan.intervalKm !== null) && parseKm(draft.currentOdometer) === null) problem = "plansOdometer";
  return { plans, problem };
}

const NUMBERS: ReadonlyArray<[VehicleDraftField, keyof UpdateVehicleInput, (text: string) => number | null]> = [
  ["modelYear", "modelYear", (text) => parseInteger(text, 1_880, 2_200)],
  ["displacementCc", "displacementCc", (text) => parseInteger(text, 1, 100_000)],
  ["powerKw", "powerKw", (text) => parseInteger(text, 1, 10_000)],
  ["fiscalHorsepower", "fiscalHorsepower", (text) => (parseCents(text, 99_999) === null ? null : Number(text.trim().replace(",", ".")))],
  ["tankCapacity", "tankCapacityMl", (text) => parseThousandths(text, 5_000_000) || null],
  ["batteryCapacity", "batteryCapacityWh", (text) => parseThousandths(text, 5_000_000) || null],
  ["homeElectricityPrice", "homeElectricityPriceMillis", (text) => parseThousandths(text, MAX_UNIT_PRICE_MILLIS)],
  ["estimatedAnnualKm", "estimatedAnnualKm", (text) => parseKm(text, 1_000_000)],
  ["purchasePrice", "purchasePriceCents", (text) => parseCents(text)],
  ["purchaseOdometer", "purchaseOdometerKm", (text) => parseKm(text)],
  ["estimatedValue", "estimatedValueCents", (text) => parseCents(text)],
];

const line = (text: string): string | null => text.trim() || null;

/** Lo que significa el borrador entero, con `null` en lo vacío, y el primer campo que no vale. */
function readVehicleDraft(draft: VehicleDraft): { values: UpdateVehicleInput; problem: VehicleDraftField | null } {
  const values: Record<string, unknown> = {
    type: draft.type,
    name: draft.name.trim(),
    plate: normalizePlate(draft.plate),
    vin: normalizeVin(draft.vin),
    fuelType: draftFuelType(draft),
    environmentalLabel: line(draft.environmentalLabel),
    isInspectionExempt: draft.isInspectionExempt,
    isTaxExempt: draft.isTaxExempt,
    ownershipKind: draft.ownershipKind,
    photoAttachmentId: draft.photoAttachmentId,
    ...draftSections(draft),
  };
  let problem: VehicleDraftField | null = draft.name.trim() ? null : "name";
  for (const key of TEXT_KEYS) values[key] = line(draft[key]);
  for (const key of DATE_KEYS) {
    values[key] = draft[key] || null;
    if (draft[key] && !isPlainDate(draft[key])) problem ??= key;
  }
  for (const [field, key, parse] of NUMBERS) {
    const text = String(draft[field] ?? "");
    const value = text.trim() === "" ? null : parse(text);
    if (text.trim() !== "" && value === null) problem ??= field;
    values[key] = value;
  }
  const facts: QuickFacts = {};
  for (const key of QUICK_FACT_KEYS) {
    const value = line(draft.quickFacts[key]);
    if (value) facts[key] = value;
  }
  if (draft.oilCapacity.trim() !== "") {
    const oilCapacityMl = parseThousandths(draft.oilCapacity, 100_000);
    if (oilCapacityMl) facts.oilCapacityMl = oilCapacityMl;
    else problem ??= "oilCapacity";
  }
  values["quickFacts"] = Object.keys(facts).length > 0 ? facts : null;
  if (draft.currentOdometer.trim() !== "" && parseKm(draft.currentOdometer) === null) problem ??= "currentOdometer";
  return { values: values as UpdateVehicleInput, problem };
}
export const vehicleDraftProblem = (draft: VehicleDraft): VehicleProblem | null => readVehicleDraft(draft).problem ?? readPlans(draft).problem;

/** El alta: lo que tiene valor; las secciones, solo si se apartan de las del tipo. */
export function vehicleCreateInput(draft: VehicleDraft): CreateVehicleInput {
  const defaults: VehicleSections = typeDefaults(draft.type);
  const isDefaultSection = (key: string, value: unknown) => VEHICLE_SECTION_KEYS.some((section) => section === key && defaults[section] === value);
  const currentOdometerKm = draftSections(draft).tracksOdometer ? parseKm(draft.currentOdometer) : null;
  const { plans } = readPlans(draft);
  return {
    ...Object.fromEntries(Object.entries(readVehicleDraft(draft).values).filter(([key, value]) => value !== null && value !== false && !isDefaultSection(key, value))),
    // `false` también cuenta en una sección que el tipo trae activada.
    ...Object.fromEntries(Object.entries(draftSections(draft)).filter(([key, value]) => !isDefaultSection(key, value))),
    ...(currentOdometerKm === null ? {} : { currentOdometerKm }),
    ...(draft.drivers.length > 0 ? { drivers: [...draft.drivers] } : {}),
    ...(plans.length > 0 ? { plans } : {}),
  } as CreateVehicleInput;
}

/** La edición: solo lo que cambia. Los conductores van aparte (`drivers.replace`). */
export function vehicleUpdateInput(draft: VehicleDraft, original: VehicleDraft): UpdateVehicleInput {
  const before = readVehicleDraft(original).values as Record<string, unknown>;
  return Object.fromEntries(Object.entries(readVehicleDraft(draft).values).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key]))) as UpdateVehicleInput;
}

/** Avisos que no impiden guardar (RF-VEH-01 d y RF-VEH-26 c). */
export function vehicleDraftWarnings(draft: Pick<VehicleDraft, "plate" | "vin">, profileKey: string): Array<"PLATE_FORMAT_UNUSUAL" | "VIN_SUSPICIOUS"> {
  const plate = normalizePlate(draft.plate);
  return [...(plate !== null && !countryProfile(profileKey).isUsualPlate(plate) ? (["PLATE_FORMAT_UNUSUAL"] as const) : []), ...(isSuspiciousVin(normalizeVin(draft.vin)) ? (["VIN_SUSPICIOUS"] as const) : [])];
}

/** Lo que propone el perfil de país; se aplica solo si la persona lo confirma (RF-VEH-20 a y RF-VEH-26 a). */
export function vehicleDraftSuggestions(draft: VehicleDraft, profileKey: string, today: PlainDate): { nextInspectionDate: PlainDate | null; environmentalLabel: string | null } {
  const profile = countryProfile(profileKey);
  const firstRegistrationDate = isPlainDate(draft.firstRegistrationDate) ? draft.firstRegistrationDate : null;
  const inspects = draftSections(draft).hasInspection && !draft.isInspectionExempt && draft.nextInspectionDate === "";
  const motor = typeDefaults(draft.type).tracksEnergy;
  return {
    nextInspectionDate: inspects ? profile.suggestInspection({ type: draft.type, firstRegistrationDate, lastInspectionDate: null, today }) : null,
    environmentalLabel: motor && draft.environmentalLabel === "" ? profile.suggestEnvironmentalLabel({ fuelType: draftFuelType(draft), firstRegistrationDate }) : null,
  };
}

/** Pone o quita un conductor. Siempre hay un principal: el marcado o, si se quita, el primero. */
export function toggleDriver(drivers: readonly VehicleDriver[], memberId: string, on: boolean): VehicleDriver[] {
  const next = on ? [...drivers.filter((driver) => driver.memberId !== memberId), { memberId, isPrimary: false }] : drivers.filter((driver) => driver.memberId !== memberId);
  return next.some((driver) => driver.isPrimary) ? [...next] : next.map((driver, index) => ({ ...driver, isPrimary: index === 0 }));
}
export const setPrimaryDriver = (drivers: readonly VehicleDriver[], memberId: string): VehicleDriver[] => drivers.map((driver) => ({ ...driver, isPrimary: driver.memberId === memberId }));

export function useVehicleForm({ vehicle, profileKey, today, decimalSeparator }: { vehicle?: VehicleDetail | undefined; profileKey: string; today: PlainDate; decimalSeparator: string }) {
  const [original] = useState<VehicleDraft>(() => (vehicle ? vehicleToDraft(vehicle, decimalSeparator) : newVehicleDraft()));
  const [draft, setDraft] = useState(original);
  return {
    draft,
    set: (patch: Partial<VehicleDraft>) => setDraft((current) => ({ ...current, ...patch })),
    setSection: (key: VehicleSectionKey, on: boolean) => setDraft((current) => ({ ...current, sections: { ...current.sections, [key]: on } })),
    setFact: (key: (typeof QUICK_FACT_KEYS)[number], value: string) => setDraft((current) => ({ ...current, quickFacts: { ...current.quickFacts, [key]: value } })),
    /** Elige o quita un mantenimiento sugerido, con su nombre ya traducido. */
    togglePlan: (key: string, title: string, on: boolean) => setDraft((current) => ({ ...current, plans: on ? { ...current.plans, [key]: { title } } : Object.fromEntries(Object.entries(current.plans).filter(([other]) => other !== key)) })),
    setPlanInterval: (key: string, patch: Partial<Pick<PlanChoice, "intervalKm" | "intervalMonths">>) =>
      setDraft((current) => {
        const choice = current.plans[key];
        return choice ? { ...current, plans: { ...current.plans, [key]: { ...choice, ...patch } } } : current;
      }),
    plans: draftPlans(draft),
    sections: draftSections(draft),
    fuelType: draftFuelType(draft),
    hasPlate: typeDefaults(draft.type).hasPlate || draft.plate !== "",
    problem: vehicleDraftProblem(draft),
    warnings: vehicleDraftWarnings(draft, profileKey),
    suggestions: vehicleDraftSuggestions(draft, profileKey, today),
    createInput: () => vehicleCreateInput(draft),
    updateInput: () => vehicleUpdateInput(draft, original),
  };
}
export type VehicleFormState = ReturnType<typeof useVehicleForm>;
