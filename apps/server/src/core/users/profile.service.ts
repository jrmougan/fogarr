import type { Me, MeUpdateInput } from "@fogarr/core/contract";
import { NotFoundError } from "@fogarr/core/kernel";
import { getRootDb } from "@/core/db/root";
import type { Actor } from "@/core/kernel";
import { getMe } from "./me.service";

/**
 * Perfil de la cuenta del actor (`contract.core.me.update`, RF-NUC-12). No hay contexto de
 * hogar: se escribe con el Kysely sin acotar y TODA sentencia lleva el `userId` del actor,
 * que sale de la sesión y nunca de la entrada: no existe forma de nombrar la cuenta de otro.
 *
 * Solo se escriben `name`, `image` (un emoji) y `locale`. El correo, `isInstanceAdmin` y
 * `disabledAt` no están en la entrada (el contrato descarta cualquier otro campo) ni en el
 * `UPDATE`.
 *
 * Con `applyNameToHouseholds`, el nombre nuevo pasa también a los miembros ACTIVOS del
 * usuario en hogares no archivados (un hogar archivado no admite escrituras, RF-NUC-25),
 * en la misma transacción. Sin ello, los miembros conservan su nombre.
 */
export async function updateMe(actor: Actor, input: MeUpdateInput, options: { now: Date }): Promise<Me> {
  const userId = actor.userId;
  if (!userId) throw new NotFoundError("Usuario no encontrado");
  const { now } = options;
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const updated = await trx
        .updateTable("core_user")
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.image === undefined ? {} : { image: input.image }),
          ...(input.locale === undefined ? {} : { locale: input.locale }),
          updatedAt: now,
        })
        .where("id", "=", userId)
        .returning("id")
        .executeTakeFirst();
      if (!updated) throw new NotFoundError("Usuario no encontrado");
      if (input.name === undefined || !input.applyNameToHouseholds) return;
      await trx
        .updateTable("core_member")
        .set({ displayName: input.name, updatedAt: now })
        .where("userId", "=", userId)
        .where("status", "=", "ACTIVE")
        .where("householdId", "in", (query) => query.selectFrom("core_household").select("id").where("status", "!=", "ARCHIVED"))
        .execute();
    });
  return getMe(actor);
}
