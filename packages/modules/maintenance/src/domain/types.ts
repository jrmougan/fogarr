import { z } from "zod";
import { openEnum } from "@fogarr/core/lib/open-enum";

/** docs/spec/06-mantenimiento.md, apartado 4.2. */
export const MAINTENANCE_PROPERTY_KINDS = ["MAIN_RESIDENCE", "SECOND_RESIDENCE", "RENTED_OUT", "ANNEX", "OTHER"] as const;
export type MaintenancePropertyKind = (typeof MAINTENANCE_PROPERTY_KINDS)[number];

export const MAINTENANCE_PROPERTY_TENURES = ["OWNED", "RENTED", "OTHER"] as const;
export type MaintenancePropertyTenure = (typeof MAINTENANCE_PROPERTY_TENURES)[number];

export const MAINTENANCE_RECURRENCE_UNITS = ["DAY", "WEEK", "MONTH", "YEAR"] as const;
export type MaintenanceRecurrenceUnit = (typeof MAINTENANCE_RECURRENCE_UNITS)[number];

/** Vivienda del hogar. */
export const propertySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: openEnum(MAINTENANCE_PROPERTY_KINDS),
  tenure: openEnum(MAINTENANCE_PROPERTY_TENURES),
  isDefault: z.boolean(),
  city: z.string().nullable(),
  sortOrder: z.number().int(),
  archivedAt: z.string().nullable(),
});
export type Property = z.infer<typeof propertySchema>;

// TODO(maintenance): createPropertySchema y el resto de entidades (estancias, elementos,
// garantías, tareas, plantillas, incidencias, intervenciones, proveedores, contratos)
// de docs/spec/06-mantenimiento.md, apartados 4 y 5.
