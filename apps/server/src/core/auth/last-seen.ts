import type { Kysely } from "kysely";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";
import type { ResolveActor } from "./resolve-actor";

// Último acceso de cada cuenta (`core_user.lastSeenAt`, RF-NUC-18), con cualquier credencial.

/** Como mucho una escritura por hora y usuario. */
export const LAST_SEEN_INTERVAL_MS = 60 * 60_000;
/** Tope del mapa en memoria: si se olvida a alguien, el `UPDATE` condicional sigue decidiendo. */
const MAX_REMEMBERED = 10_000;

const remembered = new Map<string, number>();
/** De una en una: nunca ocupa más de una conexión del `Pool`. Nunca rechaza. */
let queue: Promise<void> = Promise.resolve();

async function write(db: Kysely<DB>, userId: string, now: Date): Promise<void> {
  // Sin tocar `updatedAt`: usar la cuenta no la modifica.
  await db
    .updateTable("core_user")
    .set({ lastSeenAt: now })
    .where("id", "=", userId)
    .where((eb) => eb.or([eb("lastSeenAt", "is", null), eb("lastSeenAt", "<=", new Date(now.getTime() - LAST_SEEN_INTERVAL_MS))]))
    .execute();
}

/** Anota el acceso SIN que la petición lo espere; un fallo solo se registra. */
export function markSeen(userId: string, now: Date): void {
  const last = remembered.get(userId);
  if (last !== undefined && now.getTime() - last < LAST_SEEN_INTERVAL_MS) return;
  // Al final del mapa: el primero es siempre el anotado hace más tiempo.
  remembered.delete(userId);
  remembered.set(userId, now.getTime());
  if (remembered.size > MAX_REMEMBERED) {
    const oldest = remembered.keys().next();
    if (!oldest.done) remembered.delete(oldest.value);
  }
  // La base de datos se fija AHORA: una anotación rezagada no reabre un `Pool` ya cerrado.
  const db = getRootDb();
  queue = queue
    .then(() => write(db, userId, now))
    .catch((err: unknown) => {
      logger.warn({ err, userId }, "no se ha podido anotar el último acceso");
    });
}

/** Espera a lo que quede por anotar: antes de cerrar la base de datos, y en las pruebas. */
export async function settleLastSeen(): Promise<void> {
  await queue;
}

export function withLastSeen(resolveActor: ResolveActor, now: () => Date = () => new Date()): ResolveActor {
  return async (request, responseHeaders, clientIp) => {
    const actor = await resolveActor(request, responseHeaders, clientIp);
    if (actor?.userId) markSeen(actor.userId, now());
    return actor;
  };
}
