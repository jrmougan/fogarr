import { serviceTemplatesFor } from "@fogarr/module-vehicles/domain/service-templates";
import { typeDefaults } from "@fogarr/module-vehicles/domain/vehicle-type-defaults";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import type { In, Out } from "./contract-types";

/** Mantenimientos habituales de un tipo de vehículo (RF-VEH-15), con su nombre ya traducido. Lo que no se diga, lo habitual en el tipo. */
export async function listTemplates(ctx: HouseholdContext, input: In["serviceTemplates"]["list"], t: Translate): Promise<Out["serviceTemplates"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const defaults = typeDefaults(input.type);
  const templates = serviceTemplatesFor({ type: input.type, fuelType: input.fuelType ?? defaults.fuelType, tracksOdometer: input.tracksOdometer === undefined ? defaults.tracksOdometer : input.tracksOdometer === true });
  return { items: templates.map((template) => ({ ...template, name: t(`vehicles.serviceTemplate.${template.key}`) })) };
}
