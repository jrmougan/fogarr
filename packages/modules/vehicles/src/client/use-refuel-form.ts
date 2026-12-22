import { useState } from "react";
import { createId } from "@fogarr/core/lib/ids";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { amountsMatch, completeAmounts, energiesFor, energyUnit, type RefuelAmounts } from "../domain/energy";
import type { VehiclesSettings } from "../domain/settings";
import { MAX_QUANTITY_MILLI, MAX_UNIT_PRICE_MILLIS, VEHICLE_CHARGE_KINDS, VEHICLE_ENERGY_KINDS, type CreateRefuelInput, type Refuel, type UpdateRefuelInput, type Vehicle, type VehicleChargeKind, type VehicleEnergyKind } from "../domain/types";
import { centsText, parseCents, parseKm, parseThousandths, thousandthsText } from "./number-text";

// Lógica del formulario de repostaje (RF-VEH-08, 09 y 12), sin interfaz: la usan la web y la
// aplicación. Lo calculado nunca se escribe en su campo: se enseña al lado, y teclear en él lo fija.

export interface RefuelDraft {
  refuelDate: string;
  /** `null`: la que se propone para el vehículo elegido. */
  energyKind: VehicleEnergyKind | null;
  quantity: string;
  unitPrice: string;
  amount: string;
  odometer: string;
  isFullTank: boolean;
  missedPrevious: boolean;
  /** `null`: sin tocar (en casa, si el vehículo tiene tarifa); `""`: sin indicar. */
  chargeKind: VehicleChargeKind | "" | null;
  station: string;
  notes: string;
}
export type RefuelProblem = "date" | "quantity" | "unitPrice" | "amount" | "odometer" | "missing" | "mismatch";
type RefuelVehicle = Pick<Vehicle, "fuelType" | "tracksOdometer" | "homeElectricityPriceMillis">;

export const newRefuelDraft = (today: PlainDate): RefuelDraft => ({ refuelDate: today, energyKind: null, quantity: "", unitPrice: "", amount: "", odometer: "", isFullTank: true, missedPrevious: false, chargeKind: null, station: "", notes: "" });

export function refuelToDraft(refuel: Refuel, decimal: string): RefuelDraft {
  const { quantityMilli, unitPriceMillis, amountCents } = refuel;
  // El precio que sale de los otros dos se deja calculado, para que siga al importe si se corrige.
  const derived = completeAmounts({ quantityMilli, unitPriceMillis: null, amountCents }).unitPriceMillis === unitPriceMillis;
  return {
    refuelDate: refuel.refuelDate,
    energyKind: VEHICLE_ENERGY_KINDS.find((kind) => kind === refuel.energyKind) ?? null,
    quantity: thousandthsText(quantityMilli, decimal),
    unitPrice: derived ? "" : thousandthsText(unitPriceMillis, decimal),
    amount: centsText(amountCents, decimal),
    odometer: refuel.odometerKm === null ? "" : String(refuel.odometerKm),
    isFullTank: refuel.isFullTank,
    missedPrevious: refuel.missedPrevious,
    chargeKind: VEHICLE_CHARGE_KINDS.find((kind) => kind === refuel.chargeKind) ?? "",
    station: refuel.station ?? "",
    notes: refuel.notes ?? "",
  };
}

const optional = (text: string, parse: (text: string) => number | null): number | null | undefined => (text.trim() === "" ? null : (parse(text) ?? undefined));

export interface RefuelReading {
  energyKind: VehicleEnergyKind | null;
  energies: readonly VehicleEnergyKind[];
  unit: string | null;
  chargeKind: VehicleChargeKind | null;
  /** Lo tecleado más lo que se calcula con ello. */
  amounts: RefuelAmounts;
  /** Cuál de los tres sale de los otros dos. */
  calculated: "quantity" | "unitPrice" | "amount" | null;
  /** El importe propuesto sale de la tarifa doméstica del vehículo (RF-VEH-12). */
  fromHomePrice: boolean;
  isHomeCharge: boolean;
  problem: RefuelProblem | null;
}

/** Qué significa lo tecleado para ese vehículo. */
export function readRefuelDraft(draft: RefuelDraft, vehicle: RefuelVehicle | undefined): RefuelReading {
  const energies = energiesFor(vehicle?.fuelType ?? "OTHER");
  // Al editar, una energía que el vehículo ya no admite se conserva hasta que se cambie.
  const energyKind = draft.energyKind ?? energies[0] ?? null;
  const electric = energyKind === "ELECTRICITY";
  const homePrice = vehicle?.homeElectricityPriceMillis ?? null;
  const chargeKind = !electric ? null : draft.chargeKind === null ? (homePrice === null ? null : "HOME") : draft.chargeKind || null;
  const typed = {
    quantity: optional(draft.quantity, (text) => parseThousandths(text, MAX_QUANTITY_MILLI) || null),
    unitPrice: optional(draft.unitPrice, (text) => parseThousandths(text, MAX_UNIT_PRICE_MILLIS)),
    amount: optional(draft.amount, (text) => parseCents(text)),
  };
  const odometer = vehicle?.tracksOdometer === false ? null : optional(draft.odometer, (text) => parseKm(text));
  const fromHomePrice = chargeKind === "HOME" && homePrice !== null && typed.unitPrice === null && typed.amount === null && Boolean(typed.quantity);
  const known: RefuelAmounts = { quantityMilli: typed.quantity ?? null, unitPriceMillis: fromHomePrice ? homePrice : (typed.unitPrice ?? null), amountCents: typed.amount ?? null };
  const readable = typed.quantity !== undefined && typed.unitPrice !== undefined && typed.amount !== undefined;
  const amounts = readable ? completeAmounts(known) : known;
  const calculated = !readable
    ? null
    : known.quantityMilli === null && amounts.quantityMilli !== null
      ? "quantity"
      : known.amountCents === null && amounts.amountCents !== null
        ? "amount"
        : known.unitPriceMillis === null && amounts.unitPriceMillis !== null
          ? "unitPrice"
          : null;
  const { quantityMilli, unitPriceMillis, amountCents } = amounts;
  const mismatch = calculated === null && quantityMilli !== null && unitPriceMillis !== null && amountCents !== null && !amountsMatch({ quantityMilli, unitPriceMillis, amountCents });
  const problem: RefuelProblem | null = !isPlainDate(draft.refuelDate)
    ? "date"
    : odometer === undefined
      ? "odometer"
      : typed.quantity === undefined
        ? "quantity"
        : typed.unitPrice === undefined
          ? "unitPrice"
          : typed.amount === undefined
            ? "amount"
            : !quantityMilli || quantityMilli > MAX_QUANTITY_MILLI || (unitPriceMillis ?? 0) > MAX_UNIT_PRICE_MILLIS
              ? "missing"
              : mismatch
                ? "mismatch"
                : null;
  return { energyKind, energies, unit: energyKind && energyUnit(energyKind), chargeKind, amounts, calculated, fromHomePrice, isHomeCharge: chargeKind === "HOME", problem };
}

/** Al editar, la tarifa doméstica no se propone hasta que se toca lo que cuesta: cambiar las notas no pone un importe. */
function pricingFor(draft: RefuelDraft, refuel: Refuel | undefined, vehicle: RefuelVehicle | undefined, decimal: string): RefuelVehicle | undefined {
  if (!refuel || !vehicle) return vehicle;
  const original = refuelToDraft(refuel, decimal);
  const same = (["energyKind", "chargeKind", "quantity", "unitPrice", "amount"] as const).every((key) => draft[key] === original[key]);
  return same ? { ...vehicle, homeElectricityPriceMillis: null } : vehicle;
}

/** ¿Se propone «Añadir a Gastos»? La recarga en casa ya está en la factura de la luz (RF-VEH-12 b). */
export const refuelExpenseByDefault = (settings: Pick<VehiclesSettings, "createExpenseByDefault">, isHomeCharge: boolean): boolean => (isHomeCharge ? settings.createExpenseByDefault.homeCharge : settings.createExpenseByDefault.refuel);

const line = (text: string): string | null => text.trim() || null;

/** Lo que se guarda; solo con un borrador sin problemas. */
function refuelValues(draft: RefuelDraft, vehicle: RefuelVehicle | undefined) {
  const { energyKind, chargeKind, amounts } = readRefuelDraft(draft, vehicle);
  return {
    refuelDate: draft.refuelDate,
    ...(energyKind ? { energyKind } : {}),
    ...amounts,
    odometerKm: vehicle?.tracksOdometer === false || draft.odometer.trim() === "" ? null : parseKm(draft.odometer),
    isFullTank: draft.isFullTank,
    missedPrevious: draft.missedPrevious,
    chargeKind,
    station: line(draft.station),
    notes: line(draft.notes),
  };
}

export function refuelCreateInput(draft: RefuelDraft, vehicle: RefuelVehicle | undefined): CreateRefuelInput {
  return Object.fromEntries(Object.entries(refuelValues(draft, vehicle)).filter(([, value]) => value !== null)) as CreateRefuelInput;
}

/** Solo lo que cambia. Cantidad, precio e importe van juntos: los tres cuadran entre sí. */
export function refuelUpdateInput(draft: RefuelDraft, refuel: Refuel, vehicle: RefuelVehicle | undefined, decimal: string): UpdateRefuelInput {
  const before = { ...refuelValues(refuelToDraft(refuel, decimal), vehicle), quantityMilli: refuel.quantityMilli, unitPriceMillis: refuel.unitPriceMillis, amountCents: refuel.amountCents, odometerKm: refuel.odometerKm } as Record<string, unknown>;
  const after = refuelValues(draft, pricingFor(draft, refuel, vehicle, decimal));
  const { quantityMilli, unitPriceMillis, amountCents } = after;
  // Un vehículo que ya no lleva cuentakilómetros no borra los que se apuntaron.
  if (vehicle?.tracksOdometer === false) after.odometerKm = refuel.odometerKm;
  const changes = Object.fromEntries(Object.entries(after).filter(([key, value]) => value !== before[key]));
  const touched = ["quantityMilli", "unitPriceMillis", "amountCents"].some((key) => key in changes);
  return { ...changes, ...(touched ? { quantityMilli, unitPriceMillis, amountCents } : {}) } as UpdateRefuelInput;
}

/** Vehículos que se ofrecen al repostar: los propios primero (RF-VEH-33), sin los que no repostan. */
export function refuelVehicles<T extends Pick<Vehicle, "tracksEnergy" | "isMine" | "archivedAt" | "name">>(vehicles: readonly T[]): T[] {
  return vehicles.filter((vehicle) => vehicle.tracksEnergy && vehicle.archivedAt === null).toSorted((a, b) => Number(b.isMine) - Number(a.isMine) || a.name.localeCompare(b.name));
}
/** El que se abre: el pedido, el último usado por el miembro o el primero (RF-VEH-08 d). */
export const preselectedVehicle = <T extends { id: string }>(vehicles: readonly T[], ...wanted: ReadonlyArray<string | null | undefined>): T | undefined => {
  for (const id of wanted) {
    const found = vehicles.find((vehicle) => vehicle.id === id);
    if (found) return found;
  }
  return vehicles[0];
};

export interface RefuelFormOptions {
  vehicle: RefuelVehicle | undefined;
  settings: Pick<VehiclesSettings, "createExpenseByDefault">;
  today: PlainDate;
  /** El que se edita. */
  refuel?: Refuel | undefined;
  decimalSeparator: string;
}

export function useRefuelForm({ vehicle, settings, today, refuel, decimalSeparator }: RefuelFormOptions) {
  // Un identificador por apertura: reintentar el alta no la duplica (RF-VEH-08 e).
  const [id] = useState(createId);
  const [draft, setDraft] = useState<RefuelDraft>(() => (refuel ? refuelToDraft(refuel, decimalSeparator) : newRefuelDraft(today)));
  const reading = readRefuelDraft(draft, pricingFor(draft, refuel, vehicle, decimalSeparator));
  return {
    ...reading,
    id,
    draft,
    set: (patch: Partial<RefuelDraft>) => setDraft((current) => ({ ...current, ...patch })),
    /** El importe que quedará, tecleado o calculado, para el campo de coste. */
    amountText: centsText(reading.amounts.amountCents, decimalSeparator),
    expenseByDefault: refuelExpenseByDefault(settings, reading.isHomeCharge),
    createInput: (): CreateRefuelInput => ({ id, ...refuelCreateInput(draft, vehicle) }),
    updateInput: (): UpdateRefuelInput => (refuel ? refuelUpdateInput(draft, refuel, vehicle, decimalSeparator) : {}),
  };
}
export type RefuelFormState = ReturnType<typeof useRefuelForm>;
