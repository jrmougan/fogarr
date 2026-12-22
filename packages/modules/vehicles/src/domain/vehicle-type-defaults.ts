import type { VehicleFuelType, VehicleType } from "./enums";

/** Secciones de la ficha: qué se lleva de cada vehículo (docs/spec/05-vehiculos.md, apartado 3.10). */
export interface VehicleSections {
  tracksOdometer: boolean;
  tracksEnergy: boolean;
  hasInspection: boolean;
  hasInsurance: boolean;
  hasTax: boolean;
}
export interface VehicleTypeDefaults extends VehicleSections {
  /** Si se pregunta la matrícula; escribirla se admite siempre. */
  hasPlate: boolean;
  fuelType: VehicleFuelType;
}

const MOTOR: VehicleTypeDefaults = { hasPlate: true, tracksOdometer: true, tracksEnergy: true, hasInspection: true, hasInsurance: true, hasTax: true, fuelType: "GASOLINE" };
const LIGHT: VehicleTypeDefaults = { hasPlate: false, tracksOdometer: false, tracksEnergy: false, hasInspection: false, hasInsurance: false, hasTax: false, fuelType: "NONE" };

const DEFAULTS: Record<VehicleType, VehicleTypeDefaults> = {
  CAR: MOTOR,
  VAN: { ...MOTOR, fuelType: "DIESEL" },
  MOTORHOME: { ...MOTOR, fuelType: "DIESEL" },
  MOTORCYCLE: MOTOR,
  MOPED: MOTOR,
  BICYCLE: LIGHT,
  EBIKE: { ...LIGHT, fuelType: "ELECTRIC" },
  KICK_SCOOTER: { ...LIGHT, fuelType: "ELECTRIC" },
  TRAILER: { ...MOTOR, tracksOdometer: false, tracksEnergy: false, fuelType: "NONE" },
  OTHER: { ...LIGHT, hasPlate: true },
};
/** Con un tipo que este cliente no conoce, lo de `OTHER`. */
export const typeDefaults = (type: string): VehicleTypeDefaults => DEFAULTS[type as VehicleType] ?? DEFAULTS.OTHER;
