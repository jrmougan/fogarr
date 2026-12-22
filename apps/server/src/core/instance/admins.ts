import { sql, type Kysely, type Transaction } from "kysely";
import { NotFoundError } from "@fogarr/core/kernel";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { isWebSession, type Actor } from "@/core/kernel";

// Quién administra la instancia (docs/spec/01-nucleo.md, RF-NUC-18 y RF-NUC-67). Se lee de la base
// de datos en cada petición: retirar la administración vale en la siguiente.

/** Bloqueo consultivo de los cambios que deciden quién administra. Número arbitrario y fijo. */
const ADMINS_LOCK_KEY = "7203541960021";

export async function isActiveInstanceAdmin(userId: string, db: Kysely<DB> = getRootDb()): Promise<boolean> {
  const row = await db
    .selectFrom("core_user")
    .select("id")
    .where("id", "=", userId)
    .where("isInstanceAdmin", "=", true)
    .where("isGuest", "=", false)
    .where("disabledAt", "is", null)
    .executeTakeFirst();
  return row !== undefined;
}

const hidden = () => new NotFoundError("No encontrado");

/**
 * Primera línea de TODO servicio de administración: sesión web (ni dispositivo ni clave de API) de
 * un administrador activo. A los demás, 404: no se dice que esto exista. Devuelve su `userId`.
 */
export async function requireInstanceAdmin(actor: Actor): Promise<string> {
  if (!isWebSession(actor) || !(await isActiveInstanceAdmin(actor.userId))) throw hidden();
  return actor.userId;
}

/**
 * Pone en fila los cambios de administradores y vuelve a comprobar, ya dentro, que quien lo pide
 * lo sigue siendo: dos administradores que se retiran o desactivan el uno al otro a la vez no
 * dejan la instancia sin ninguno. Va lo primero en la transacción, antes de bloquear filas.
 */
export async function lockInstanceAdmins(trx: Transaction<DB>, actorUserId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(${ADMINS_LOCK_KEY}::bigint)`.execute(trx);
  if (!(await isActiveInstanceAdmin(actorUserId, trx))) throw hidden();
}
