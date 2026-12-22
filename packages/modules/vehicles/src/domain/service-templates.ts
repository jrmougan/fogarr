import type { VehicleFuelType, VehicleType } from "./enums";

// Catálogo de mantenimientos habituales (docs/spec/05-vehiculos.md, RF-VEH-15). Intervalos
// ORIENTATIVOS: quien los elige los puede cambiar; manda el manual del vehículo. La clave es estable y
// su nombre está en `vehicles.serviceTemplate.<key>`.

export interface ServiceTemplate {
  key: string;
  intervalKm: number | null;
  intervalMonths: number | null;
}
interface Definition extends ServiceTemplate {
  types: readonly VehicleType[];
  /** Sin ellos, con cualquier energía (también eléctrico). */
  fuels?: readonly VehicleFuelType[];
}

const FOUR_WHEELS: readonly VehicleType[] = ["CAR", "VAN", "MOTORHOME"];
const TWO_WHEELS: readonly VehicleType[] = ["MOTORCYCLE", "MOPED"];
const MOTOR = [...FOUR_WHEELS, ...TWO_WHEELS];
const SPARK: readonly VehicleFuelType[] = ["GASOLINE", "HYBRID_GASOLINE", "PLUGIN_HYBRID_GASOLINE", "LPG_BIFUEL", "CNG_BIFUEL"];
const DIESEL: readonly VehicleFuelType[] = ["DIESEL", "HYBRID_DIESEL", "PLUGIN_HYBRID_DIESEL"];
const COMBUSTION = [...SPARK, ...DIESEL];

const TEMPLATES: readonly Definition[] = [
  { key: "engineOil", types: FOUR_WHEELS, fuels: COMBUSTION, intervalKm: 15_000, intervalMonths: 12 },
  { key: "engineOil", types: TWO_WHEELS, fuels: COMBUSTION, intervalKm: 6_000, intervalMonths: 12 },
  { key: "airFilter", types: MOTOR, fuels: COMBUSTION, intervalKm: 30_000, intervalMonths: 24 },
  { key: "cabinFilter", types: FOUR_WHEELS, intervalKm: 15_000, intervalMonths: 12 },
  { key: "fuelFilter", types: FOUR_WHEELS, fuels: DIESEL, intervalKm: 60_000, intervalMonths: 48 },
  { key: "sparkPlugs", types: MOTOR, fuels: SPARK, intervalKm: 60_000, intervalMonths: 48 },
  { key: "timingBelt", types: FOUR_WHEELS, fuels: COMBUSTION, intervalKm: 120_000, intervalMonths: 72 },
  { key: "brakeFluid", types: MOTOR, intervalKm: null, intervalMonths: 24 },
  { key: "brakePads", types: MOTOR, intervalKm: 30_000, intervalMonths: 24 },
  { key: "coolant", types: [...FOUR_WHEELS, "MOTORCYCLE"], intervalKm: null, intervalMonths: 60 },
  { key: "tyres", types: MOTOR, intervalKm: 40_000, intervalMonths: 72 },
  { key: "battery", types: MOTOR, intervalKm: null, intervalMonths: 48 },
  { key: "airConditioning", types: FOUR_WHEELS, intervalKm: null, intervalMonths: 24 },
  { key: "driveChain", types: ["MOTORCYCLE"], intervalKm: 1_000, intervalMonths: null },
  { key: "bikeService", types: ["BICYCLE", "EBIKE", "KICK_SCOOTER"], intervalKm: null, intervalMonths: 12 },
  { key: "bikeChain", types: ["BICYCLE", "EBIKE"], intervalKm: null, intervalMonths: 12 },
  { key: "bikeBrakes", types: ["BICYCLE", "EBIKE", "KICK_SCOOTER"], intervalKm: null, intervalMonths: 12 },
  { key: "wheelBearings", types: ["TRAILER"], intervalKm: null, intervalMonths: 24 },
];
export const SERVICE_TEMPLATE_KEYS = [...new Set(TEMPLATES.map((template) => template.key))];

/** Las que se le ofrecen a un vehículo. Sin cuentakilómetros, solo por tiempo. */
export function serviceTemplatesFor({ type, fuelType, tracksOdometer }: { type: string; fuelType: string; tracksOdometer: boolean }): ServiceTemplate[] {
  return TEMPLATES.filter(({ types, fuels }) => (types as readonly string[]).includes(type) && (!fuels || (fuels as readonly string[]).includes(fuelType)))
    .map(({ key, intervalKm, intervalMonths }) => ({ key, intervalKm: tracksOdometer ? intervalKm : null, intervalMonths }))
    .filter(({ intervalKm, intervalMonths }) => intervalKm !== null || intervalMonths !== null);
}
