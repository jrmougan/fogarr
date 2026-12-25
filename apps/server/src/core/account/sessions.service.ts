import type { Transaction } from "kysely";
import type { Session } from "@fogarr/core/contract";
import { NotFoundError, PolicyError, UnauthorizedError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { instantFromDb, jsonb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { requireWebActor } from "@/core/identity";
import type { Actor } from "@/core/kernel";
import { cancelEmailLinks, lockUser } from "@/core/users";
import { parseUserAgent } from "./user-agent";

// Sesiones web de MI cuenta (docs/spec/01-nucleo.md, RF-NUC-14). `core_session` se consulta en cada
// petición, sin copia en ninguna parte: cerrar una sesión es borrar su fila, y su siguiente petición
// recibe 401. Ni el token ni la IP de una sesión salen de aquí.
//
// Cerrar otra sesión anula también los enlaces de correo pendientes (RF-NUC-177): pudo pedirlos ella.

export interface SessionCall {
  actor: Actor;
  sessionId: string | null;
  clientIp: string | null;
  now: Date;
}

/** Mis sesiones sin caducar: la que hace la petición, primero; después, la usada hace menos. */
export async function listSessions(call: SessionCall): Promise<{ items: Session[]; nextCursor: null }> {
  const userId = requireWebActor(call.actor);
  const rows = await getRootDb()
    .selectFrom("core_session")
    .select(["id", "userAgent", "createdAt", "lastSeenAt"])
    .where("userId", "=", userId)
    .where("expiresAt", ">", call.now)
    .execute();
  const items = rows
    .map((row) => ({ ...row, seenAt: row.lastSeenAt ?? row.createdAt, current: row.id === call.sessionId }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.seenAt.getTime() - a.seenAt.getTime() || (a.id < b.id ? -1 : 1));
  return {
    items: items.map((row) => ({ id: row.id, ...parseUserAgent(row.userAgent), createdAt: instantFromDb(row.createdAt), lastSeenAt: instantFromDb(row.seenAt), current: row.current })),
    nextCursor: null,
  };
}

/**
 * Transacción de una petición sobre sesiones, con la cuenta bloqueada y la sesión que la hace todavía
 * viva: de dos sesiones que se cierran la una a la otra a la vez, solo una lo consigue.
 */
async function withLiveSession<T>(call: SessionCall, change: (trx: Transaction<DB>, own: { userId: string; sessionId: string }) => Promise<T>): Promise<T> {
  const userId = requireWebActor(call.actor);
  const { sessionId } = call;
  if (sessionId === null) throw new UnauthorizedError("La sesión ya no vale");
  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      await lockUser(trx, userId);
      const own = await trx.selectFrom("core_session").select("id").where("id", "=", sessionId).where("userId", "=", userId).where("expiresAt", ">", call.now).executeTakeFirst();
      if (!own) throw new UnauthorizedError("La sesión ya no vale");
      return change(trx, { userId, sessionId });
    });
}

async function recordClosed(trx: Transaction<DB>, call: SessionCall, userId: string, count: number): Promise<void> {
  if (count === 0) return;
  await trx
    .insertInto("core_security_event")
    .values(Array.from({ length: count }, () => ({ id: createId(), userId, kind: "session.revoked", ip: call.clientIp, detail: jsonb({ reason: "USER" }), createdAt: call.now })))
    .execute();
}

/** Cierra otra de MIS sesiones. La ajena y la que no existe son el mismo 404; la que se está usando, 409. */
export async function removeSession(call: SessionCall, sessionId: string): Promise<{ id: string; revoked: true }> {
  return withLiveSession(call, async (trx, own) => {
    if (sessionId === own.sessionId) throw new PolicyError("CURRENT_SESSION", "Es la sesión que hace la petición");
    const closed = await trx.deleteFrom("core_session").where("id", "=", sessionId).where("userId", "=", own.userId).where("expiresAt", ">", call.now).returning("id").execute();
    if (closed.length === 0) throw new NotFoundError("Sesión no encontrada");
    await cancelEmailLinks(trx, own.userId);
    await recordClosed(trx, call, own.userId, closed.length);
    return { id: sessionId, revoked: true as const };
  });
}

/** Cierra todas mis sesiones menos la que hace la petición. */
export async function removeOtherSessions(call: SessionCall): Promise<{ revoked: number }> {
  return withLiveSession(call, async (trx, own) => {
    const closed = await trx.deleteFrom("core_session").where("userId", "=", own.userId).where("id", "!=", own.sessionId).returning("expiresAt").execute();
    // Las caducadas se borran de paso, pero ya no estaban abiertas.
    const revoked = closed.filter((session) => session.expiresAt > call.now).length;
    // También si no queda ninguna abierta: es la forma de anular un cambio de correo sin tener contraseña.
    await cancelEmailLinks(trx, own.userId);
    await recordClosed(trx, call, own.userId, revoked);
    return { revoked };
  });
}
