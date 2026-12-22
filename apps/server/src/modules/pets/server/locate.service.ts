import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readPet } from "./common";
import type { In, Out } from "./contract-types";
import { notFound } from "./errors";
import { canReadChild, findChildren, isChild, PATHS } from "./resolvers";

/** Ruta canónica de un registro, para `/pets/go/{entityType}/{entityId}`. Lo que no se puede leer, 404. */
export async function locateEntity(ctx: HouseholdContext, input: In["entities"]["locate"], _t: Translate): Promise<Out["entities"]["locate"]> {
  requirePermission(ctx, "pets.pet.read");
  const { entityType, entityId } = input;
  if (entityType === "pet") return { petId: (await readPet(ctx, entityId)).id, path: PATHS.pet(entityId) };
  if (!isChild(entityType) || !canReadChild(ctx, entityType)) throw notFound("Registro");
  const [found] = await findChildren(ctx.db, entityType, [entityId]);
  if (!found) throw notFound("Registro");
  return { petId: found.petId, path: found.path ?? PATHS[entityType](found.petId, found.id) };
}
