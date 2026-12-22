import type { VehicleEnergyKind, VehicleFuelType } from "./enums";

// Energías, unidades y aritmética del repostaje (docs/spec/05-vehiculos.md, apartado 4.1 y
// RF-VEH-08). Todo en enteros: cantidades en milésimas de unidad, precios en milésimas de moneda por
// unidad e importes en céntimos. Los límites de los esquemas mantienen los productos por debajo de 2^53.

export type EnergyUnit = "L" | "kg" | "kWh";

const UNITS: Record<VehicleEnergyKind, EnergyUnit> = { GASOLINE: "L", DIESEL: "L", LPG: "L", CNG: "kg", HYDROGEN: "kg", ELECTRICITY: "kWh" };
/** Unidad de la cantidad; con una energía que este cliente no conoce, `null`. */
export const energyUnit = (kind: string): EnergyUnit | null => UNITS[kind as VehicleEnergyKind] ?? null;

const ALL: readonly VehicleEnergyKind[] = ["GASOLINE", "DIESEL", "LPG", "CNG", "HYDROGEN", "ELECTRICITY"];
/** La primera es la que se propone. */
const BY_FUEL: Record<VehicleFuelType, readonly VehicleEnergyKind[]> = {
  GASOLINE: ["GASOLINE"],
  DIESEL: ["DIESEL"],
  ELECTRIC: ["ELECTRICITY"],
  HYBRID_GASOLINE: ["GASOLINE"],
  HYBRID_DIESEL: ["DIESEL"],
  PLUGIN_HYBRID_GASOLINE: ["GASOLINE", "ELECTRICITY"],
  PLUGIN_HYBRID_DIESEL: ["DIESEL", "ELECTRICITY"],
  LPG_BIFUEL: ["LPG", "GASOLINE"],
  CNG_BIFUEL: ["CNG", "GASOLINE"],
  HYDROGEN: ["HYDROGEN"],
  NONE: [],
  OTHER: ALL,
};
export const energiesFor = (fuelType: string): readonly VehicleEnergyKind[] => BY_FUEL[fuelType as VehicleFuelType] ?? ALL;

/** Importe de una cantidad a un precio, al céntimo más próximo. */
export const amountFor = (quantityMilli: number, unitPriceMillis: number): number => Math.round((quantityMilli * unitPriceMillis) / 10_000);
/** Precio por unidad (milésimas) que da ese importe. */
export const unitPriceFor = (quantityMilli: number, amountCents: number): number => Math.round((amountCents * 10_000) / quantityMilli);
/** Cantidad (milésimas) que da ese importe a ese precio; sin precio, `null`. */
export const quantityFor = (amountCents: number, unitPriceMillis: number): number | null => (unitPriceMillis > 0 ? Math.round((amountCents * 10_000) / unitPriceMillis) : null);

/** Cantidad × precio y total cuadran si difieren como máximo 2 céntimos o un 1 % (RF-VEH-08 a). */
export function amountsMatch(input: { quantityMilli: number; unitPriceMillis: number; amountCents: number }): boolean {
  const difference = Math.abs(amountFor(input.quantityMilli, input.unitPriceMillis) - input.amountCents);
  return difference <= 2 || difference * 100 <= input.amountCents;
}

export interface RefuelAmounts {
  quantityMilli: number | null;
  unitPriceMillis: number | null;
  amountCents: number | null;
}
/** Con dos de los tres valores, calcula el que falta; si no, los devuelve igual. */
export function completeAmounts(values: RefuelAmounts): RefuelAmounts {
  const { quantityMilli, unitPriceMillis, amountCents } = values;
  if (quantityMilli && unitPriceMillis !== null && amountCents === null) return { ...values, amountCents: amountFor(quantityMilli, unitPriceMillis) };
  if (quantityMilli && unitPriceMillis === null && amountCents !== null) return { ...values, unitPriceMillis: unitPriceFor(quantityMilli, amountCents) };
  if (quantityMilli === null && unitPriceMillis !== null && amountCents !== null) return { ...values, quantityMilli: quantityFor(amountCents, unitPriceMillis) };
  return values;
}
