import type { Transaction } from "kysely";
import type { ApiKey, ApiKeyCreated, ApiKeyCreateInput, ApiKeyRemoveOutput } from "@fogarr/core/contract";
import {
  API_KEY_MAX_ACTIVE,
  ForbiddenError,
  NotFoundError,
  PolicyError,
  RateLimitedError,
  apiKeyExpiresAt,
  isApiKeyExpired,
  type ApiKeyRevokedReason,
} from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { instantFromDb, jsonb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { isWebSession, type Actor } from "@/core/kernel";
import { API_KEY_CREATE_RULE, consumeRateLimit } from "@/core/rate-limit";
import { apiKeyLookup, generateApiKey, sameHash } from "./keys";

// Claves de API personales (docs/spec/01-nucleo.md, RF-NUC-140; 03-tenancy-y-seguridad.md,
// apartado 5.1). Una clave es del USUARIO, no de un hogar: no hay `HouseholdContext` y se usa
// el Kysely sin acotar, con el `userId` del actor a mano en cada consulta. Ninguna clave ni
// ningún hash sale de aquí hacia un registro, y la clave en claro solo sale en la respuesta
// de `createApiKey`.

/** `lastUsedAt` y `lastIp` se refrescan como mucho cada 5 minutos: no hay una escritura por petición. */
const LAST_USED_THROTTLE_MS = 5 * 60_000;
/** Una clave revocada o caducada se borra a los 30 días: ya no autentica y la lista no la necesita. */
export const API_KEY_RETENTION_MS = 30 * 24 * 60 * 60_000;

type Trx = Transaction<DB>;

async function recordEvent(
  trx: Trx,
  event: { userId: string; kind: "apiKey.created" | "apiKey.revoked"; apiKeyId: string; ip: string | null; detail?: Record<string, string>; now: Date },
): Promise<void> {
  await trx
    .insertInto("core_security_event")
    .values({
      id: createId(),
      userId: event.userId,
      kind: event.kind,
      ip: event.ip,
      // Solo el identificador de la fila: nunca la clave, su prefijo ni su hash.
      detail: jsonb({ apiKeyId: event.apiKeyId, ...event.detail }),
      createdAt: event.now,
    })
    .execute();
}

interface RevokeOptions {
  reason: ApiKeyRevokedReason;
  now: Date;
  ip: string | null;
}

/** Marca como revocadas las claves vivas que cumplen el filtro. Devuelve sus identificadores. */
async function revokeWhere(trx: Trx, filter: { userId: string; apiKeyId?: string; householdId?: string }, options: RevokeOptions): Promise<string[]> {
  let query = trx
    .updateTable("core_api_key")
    .set({ revokedAt: options.now, revokedReason: options.reason, updatedAt: options.now })
    .where("userId", "=", filter.userId)
    .where("revokedAt", "is", null);
  if (filter.apiKeyId !== undefined) query = query.where("id", "=", filter.apiKeyId);
  if (filter.householdId !== undefined) query = query.where("scopeHouseholdId", "=", filter.householdId);
  const revoked = await query.returning("id").execute();
  for (const key of revoked) {
    await recordEvent(trx, { userId: filter.userId, kind: "apiKey.revoked", apiKeyId: key.id, ip: options.ip, detail: { reason: options.reason }, now: options.now });
  }
  return revoked.map((key) => key.id);
}

/**
 * Revoca TODAS las claves de un usuario dentro de la transacción de quien llama (cambio y
 * restablecimiento de contraseña, desactivación de la cuenta). Devuelve cuántas estaban sin revocar.
 */
export async function revokeUserApiKeys(trx: Trx, userId: string, options: RevokeOptions): Promise<number> {
  return (await revokeWhere(trx, { userId }, options)).length;
}

/**
 * Revoca las claves de un usuario LIMITADAS a ese hogar, dentro de la transacción de su baja
 * (RF-NUC-39). Las que valen para todos sus hogares siguen vivas: en ese hogar ya responden
 * 404 porque la pertenencia se lee en cada petición.
 */
export async function revokeHouseholdApiKeys(trx: Trx, target: { userId: string; householdId: string }, options: Omit<RevokeOptions, "reason">): Promise<number> {
  return (await revokeWhere(trx, target, { ...options, reason: "MEMBER_LEFT" })).length;
}

// ------------------------------------------------------------------ Gestión (solo sesión web)

function requireWebSession(actor: Actor): string {
  // Ni una clave de API ni una credencial de dispositivo gestionan claves (03-tenancy-y-seguridad.md, 5.3).
  if (!isWebSession(actor)) throw new ForbiddenError("Gestionar las claves de API exige una sesión web");
  return actor.userId;
}

const KEY_COLUMNS = ["k.id", "k.name", "k.prefix", "k.scopeHouseholdId", "k.readOnly", "k.createdAt", "k.lastUsedAt", "k.expiresAt", "h.name as householdName"] as const;

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  scopeHouseholdId: string | null;
  readOnly: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
  householdName: string | null;
}

function toApiKey(row: KeyRow, now: Date): ApiKey {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    household: row.scopeHouseholdId === null ? null : { id: row.scopeHouseholdId, name: row.householdName ?? "" },
    createdAt: instantFromDb(row.createdAt),
    lastUsedAt: instantFromDb(row.lastUsedAt),
    expiresAt: instantFromDb(row.expiresAt),
    expired: isApiKeyExpired(row.expiresAt, now),
    readOnly: row.readOnly,
  };
}

/**
 * Mis claves sin revocar, la más reciente primero (`contract.core.apiKeys.list`). Las
 * caducadas siguen en la lista, marcadas, hasta que la limpieza las borra. Nunca la clave ni
 * su hash.
 */
export async function listApiKeys(actor: Actor, options: { now: Date }): Promise<{ items: ApiKey[]; nextCursor: null }> {
  const userId = requireWebSession(actor);
  const rows = await getRootDb()
    .selectFrom("core_api_key as k")
    // El nombre de un hogar a la espera de borrarse no se enseña (RF-NUC-28); la clave sí, para poder revocarla.
    .leftJoin("core_household as h", (join) => join.onRef("h.id", "=", "k.scopeHouseholdId").on("h.removalDueAt", "is", null))
    .select(KEY_COLUMNS)
    .where("k.userId", "=", userId)
    .where("k.revokedAt", "is", null)
    .orderBy("k.createdAt", "desc")
    .orderBy("k.id", "desc")
    .execute();
  return { items: rows.map((row) => toApiKey(row, options.now)), nextCursor: null };
}

export interface ApiKeyRequestOptions {
  now: Date;
  clientIp: string | null;
}

/**
 * Crea una clave de API (`contract.core.apiKeys.create`, RF-NUC-140).
 *
 *  - Solo con SESIÓN WEB: ni una clave ni un dispositivo crean claves.
 *  - Los invitados y las cuentas desactivadas no pueden.
 *  - Limitada a un hogar solo si el usuario es miembro ACTIVO de él; si no, 404, igual que
 *    un hogar que no existe.
 *  - Caduca siempre: 30, 90 (por defecto) o 365 días.
 *  - De solo lectura (`readOnly`, RF-NUC-141) si se pide; no se puede cambiar después.
 *  - Se guarda el sha256; la clave en claro solo existe en esta respuesta.
 */
export async function createApiKey(actor: Actor, input: ApiKeyCreateInput, options: ApiKeyRequestOptions): Promise<ApiKeyCreated> {
  const userId = requireWebSession(actor);
  const { now } = options;
  const verdict = await consumeRateLimit(`api-key-create:${userId}`, API_KEY_CREATE_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });

  const key = generateApiKey();
  const id = createId();
  const expiresAt = apiKeyExpiresAt(now, input.expiresInDays);
  const householdId = input.householdId ?? null;
  const readOnly = input.readOnly ?? false;
  const householdName = await getRootDb()
    .transaction()
    .execute(async (trx) => {
      // El hogar, antes que el usuario, como la baja de un miembro (que revoca sus claves): al revés
      // se bloquearían entre sí, y una clave creada a la vez que sale quedaría viva (RF-NUC-39).
      if (householdId !== null) await trx.selectFrom("core_household").select("id").where("id", "=", householdId).forKeyShare().execute();
      // Bloquea la fila del usuario: dos creaciones simultáneas no saltan el tope.
      const user = await trx.selectFrom("core_user").select(["id", "isGuest", "disabledAt"]).where("id", "=", userId).forUpdate().executeTakeFirst();
      if (!user || user.isGuest || user.disabledAt !== null) throw new ForbiddenError("Esta cuenta no puede crear claves de API");
      let name: string | null = null;
      if (householdId !== null) {
        const household = await trx
          .selectFrom("core_member as m")
          .innerJoin("core_household as h", "h.id", "m.householdId")
          .select("h.name")
          .where("m.householdId", "=", householdId)
          .where("m.userId", "=", userId)
          .where("m.status", "=", "ACTIVE")
          .where("h.removalDueAt", "is", null)
          .executeTakeFirst();
        if (!household) throw new NotFoundError("Hogar no encontrado");
        name = household.name;
      }
      const alive = await trx.selectFrom("core_api_key").select("id").where("userId", "=", userId).where("revokedAt", "is", null).where("expiresAt", ">", now).execute();
      if (alive.length >= API_KEY_MAX_ACTIVE) throw new PolicyError("API_KEY_LIMIT", "Has alcanzado el máximo de claves de API", { max: API_KEY_MAX_ACTIVE });
      await trx
        .insertInto("core_api_key")
        .values({ id, userId, name: input.name, prefix: key.prefix, keyHash: key.hash, scopeHouseholdId: householdId, readOnly, expiresAt, createdAt: now, updatedAt: now })
        .execute();
      await recordEvent(trx, { userId, kind: "apiKey.created", apiKeyId: id, ip: options.clientIp, now });
      return name;
    });
  return {
    ...toApiKey({ id, name: input.name, prefix: key.prefix, scopeHouseholdId: householdId, readOnly, createdAt: now, lastUsedAt: null, expiresAt, householdName }, now),
    key: key.value,
  };
}

/**
 * Revoca una de MIS claves (`contract.core.apiKeys.remove`): deja de autenticar en la
 * siguiente petición. La de otra persona no existe (404). Repetirlo no cambia nada.
 */
export async function removeApiKey(actor: Actor, apiKeyId: string, options: ApiKeyRequestOptions): Promise<ApiKeyRemoveOutput> {
  const userId = requireWebSession(actor);
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const own = await trx.selectFrom("core_api_key").select("id").where("id", "=", apiKeyId).where("userId", "=", userId).forUpdate().executeTakeFirst();
      if (!own) throw new NotFoundError("Clave de API no encontrada");
      await revokeWhere(trx, { userId, apiKeyId }, { reason: "USER", now: options.now, ip: options.clientIp });
    });
  return { id: apiKeyId, revoked: true };
}

// ------------------------------------------------------------------ Validación por petición

export type ApiKeyAccess = { ok: true; userId: string; apiKeyId: string; householdId: string | null; readOnly: boolean } | { ok: false };

/**
 * Valida una clave EN CADA PETICIÓN contra `core_api_key` (lo llama `resolveActor`): no hay
 * JWT ni caché, así que revocar es inmediato. Una clave mal formada, desconocida, revocada,
 * caducada o de una cuenta desactivada o de invitado falla IGUAL: quien llama no distingue
 * el motivo.
 */
export async function resolveApiKeyAccess(token: string, options: ApiKeyRequestOptions): Promise<ApiKeyAccess> {
  const hash = apiKeyLookup(token);
  if (hash === null) return { ok: false };
  const { now, clientIp } = options;
  const root = getRootDb();
  const key = await root
    .selectFrom("core_api_key as k")
    .innerJoin("core_user as u", "u.id", "k.userId")
    .select(["k.id", "k.userId", "k.keyHash", "k.scopeHouseholdId", "k.expiresAt", "k.revokedAt", "k.lastUsedAt", "k.readOnly", "u.disabledAt", "u.isGuest"])
    .where("k.keyHash", "=", hash)
    .executeTakeFirst();
  if (!key || !sameHash(key.keyHash, hash)) return { ok: false };
  if (key.revokedAt !== null || isApiKeyExpired(key.expiresAt, now)) return { ok: false };
  if (key.disabledAt !== null || key.isGuest) return { ok: false };
  if (key.lastUsedAt === null || key.lastUsedAt.getTime() + LAST_USED_THROTTLE_MS <= now.getTime()) {
    await root.updateTable("core_api_key").set({ lastUsedAt: now, lastIp: clientIp }).where("id", "=", key.id).where("revokedAt", "is", null).execute();
  }
  return { ok: true, userId: key.userId, apiKeyId: key.id, householdId: key.scopeHouseholdId, readOnly: key.readOnly };
}

// ------------------------------------------------------------------ Limpieza

/**
 * Limpieza horaria (`core.maintenance.cleanup`): borra las claves revocadas o caducadas hace
 * más de 30 días. Ya no autenticaban: borrarlas no cambia ninguna respuesta.
 */
export async function cleanupApiKeys(now: Date): Promise<number> {
  const before = new Date(now.getTime() - API_KEY_RETENTION_MS);
  const deleted = await getRootDb()
    .deleteFrom("core_api_key")
    .where((eb) => eb.or([eb("revokedAt", "<", before), eb("expiresAt", "<", before)]))
    .returning("id")
    .execute();
  return deleted.length;
}
