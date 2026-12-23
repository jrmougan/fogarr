import type { Kysely } from "kysely";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";
import type { ResolveActor } from "./resolve-actor";

// Último acceso de cada cuenta (`core_user.lastSeenAt`, RF-NUC-18), con cualquier credencial, y de
// cada sesión web (`core_session.lastSeenAt`, RF-NUC-14).

/** Como mucho una escritura por hora y usuario. */
export const LAST_SEEN_INTERVAL_MS = 60 * 60_000;
/** Como mucho una escritura cada 5 minutos y sesión. */
export const SESSION_SEEN_INTERVAL_MS = 5 * 60_000;
/** Tope del mapa en memoria: si se olvida a alguien, el `UPDATE` condicional sigue decidiendo. */
const MAX_REMEMBERED = 10_000;

/** De una en una: nunca ocupa más de una conexión del `Pool`. Nunca rechaza. */
let queue: Promise<void> = Promise.resolve();

async function write(db: Kysely<DB>, table: "core_user" | "core_session", id: string, now: Date, intervalMs: number): Promise<void> {
  // Sin tocar `updatedAt`: usar la cuenta no la modifica, y el de la sesión es de Better Auth.
  await db
    .updateTable(table)
    .set({ lastSeenAt: now })
    .where("id", "=", id)
    .where((eb) => eb.or([eb("lastSeenAt", "is", null), eb("lastSeenAt", "<=", new Date(now.getTime() - intervalMs))]))
    .execute();
}

/** Anota el acceso SIN que la petición lo espere; un fallo solo se registra. */
function createMarker(table: "core_user" | "core_session", intervalMs: number): (id: string, now: Date) => void {
  const remembered = new Map<string, number>();
  return (id, now) => {
    const last = remembered.get(id);
    if (last !== undefined && now.getTime() - last < intervalMs) return;
    // Al final del mapa: el primero es siempre el anotado hace más tiempo.
    remembered.delete(id);
    remembered.set(id, now.getTime());
    if (remembered.size > MAX_REMEMBERED) {
      const oldest = remembered.keys().next();
      if (!oldest.done) remembered.delete(oldest.value);
    }
    // La base de datos se fija AHORA: una anotación rezagada no reabre un `Pool` ya cerrado.
    const db = getRootDb();
    queue = queue
      .then(() => write(db, table, id, now, intervalMs))
      .catch((err: unknown) => {
        logger.warn({ err, table, id }, "no se ha podido anotar el último acceso");
      });
  };
}

export const markSeen = createMarker("core_user", LAST_SEEN_INTERVAL_MS);
export const markSessionSeen = createMarker("core_session", SESSION_SEEN_INTERVAL_MS);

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
