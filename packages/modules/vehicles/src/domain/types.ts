import { z } from "zod";
import { openEnum } from "@fogarr/core/lib/open-enum";

/** docs/spec/05-vehiculos.md, apartado 4.1. */
export const VEHICLE_TYPES = [
  "CAR", "VAN", "MOTORHOME", "MOTORCYCLE", "MOPED", "BICYCLE", "EBIKE", "KICK_SCOOTER", "TRAILER", "OTHER",
] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const VEHICLE_FUEL_TYPES = [
  "GASOLINE", "DIESEL", "ELECTRIC", "HYBRID_GASOLINE", "HYBRID_DIESEL", "PLUGIN_HYBRID_GASOLINE",
  "PLUGIN_HYBRID_DIESEL", "LPG_BIFUEL", "CNG_BIFUEL", "HYDROGEN", "NONE", "OTHER",
] as const;
export type VehicleFuelType = (typeof VEHICLE_FUEL_TYPES)[number];

/** Ficha resumida de un vehículo (la del garaje). */
export const vehicleSchema = z.object({
  id: z.string(),
  type: openEnum(VEHICLE_TYPES),
  name: z.string(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  plate: z.string().nullable(),
  fuelType: openEnum(VEHICLE_FUEL_TYPES),
  currentOdometerKm: z.number().int().nullable(),
  /** Fecha civil "YYYY-MM-DD". */
  nextInspectionDate: z.string().nullable(),
  archivedAt: z.string().nullable(),
});
export type Vehicle = z.infer<typeof vehicleSchema>;

// TODO(vehicles): createVehicleSchema y el resto de entidades (lecturas, repostajes,
// planes, intervenciones, ITV, pólizas…) de docs/spec/05-vehiculos.md, apartados 4 y 5.
