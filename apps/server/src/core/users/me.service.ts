import type { Me } from "@fogarr/core/contract";
import { NotFoundError } from "@fogarr/core/kernel";
import { getRootDb } from "@/core/db/root";
import type { Actor } from "@/core/kernel";

/**
 * Usuario de la sesión y hogares en los que es miembro ACTIVO (`contract.core.me.get`).
 * No hay contexto de hogar: se lee con el Kysely sin acotar y los dos filtros llevan el
 * `userId` del actor a mano.
 */
export async function getMe(actor: Actor): Promise<Me> {
  if (!actor.userId) throw new NotFoundError("Usuario no encontrado");
  const root = getRootDb();
  const user = await root
    .selectFrom("core_user")
    .select(["id", "name", "email", "image", "locale", "isInstanceAdmin"])
    .where("id", "=", actor.userId)
    .executeTakeFirst();
  if (!user) throw new NotFoundError("Usuario no encontrado");
  const households = await root
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .where("m.userId", "=", actor.userId)
    .where("m.status", "=", "ACTIVE")
    .select(["h.id", "h.name", "h.type", "h.status", "m.role"])
    .orderBy("h.createdAt", "asc")
    .orderBy("h.id", "asc")
    .execute();
  return { ...user, households };
}
