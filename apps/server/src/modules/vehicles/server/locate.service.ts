import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readVehicle } from "./common";
import type { In, Out } from "./contract-types";
import { notFound } from "./errors";
import { findChildren, PATHS } from "./resolvers";

type Child = Exclude<keyof typeof PATHS, "vehicle">;
const isChild = (type: string): type is Child => type !== "vehicle" && Object.hasOwn(PATHS, type);

/** Ruta canónica de un registro, para `/vehicles/go/{entityType}/{entityId}` (apartado 4.4). */
export async function locateEntity(ctx: HouseholdContext, input: In["entities"]["locate"], _t: Translate): Promise<Out["entities"]["locate"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const { entityType, entityId } = input;
  if (entityType === "vehicle") return { vehicleId: (await readVehicle(ctx, entityId)).id, path: PATHS.vehicle(entityId) };
  const [found] = isChild(entityType) ? await findChildren(ctx.db, entityType, [entityId]) : [];
  if (!found || !isChild(entityType)) throw notFound("Registro");
  return { vehicleId: found.vehicleId, path: PATHS[entityType](found.vehicleId, found.id) };
}
