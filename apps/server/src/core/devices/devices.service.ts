import type { Transaction } from "kysely";
import type { Device, DeviceCredentials, DeviceInfo, DeviceRemoveOutput, DeviceTokenInput, PairingCreated, PairingCreateInput } from "@fogarr/core/contract";
import {
  DEVICE_ACCESS_TOKEN_TTL_MS,
  DEVICE_IDLE_TTL_MS,
  DEVICE_REFRESH_GRACE_MS,
  DeniedError,
  DeviceRevokedError,
  FeatureDisabledError,
  ForbiddenError,
  NotFoundError,
  PAIRING_CODE_TTL_MS,
  RateLimitedError,
  UnauthorizedError,
  ValidationError,
  normalizePairingCode,
  type DevicePlatform,
  type DeviceRevokedReason,
} from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { instantFromDb, jsonb, tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { isWebSession, logger, type Actor } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import {
  clientKey,
  consumeRateLimit,
  DEVICE_REFRESH_RULE,
  PAIRING_CREATE_RULE,
  PAIRING_REDEEM_RULE,
  type RateLimitRule,
} from "@/core/rate-limit";
import {
  accessTokenLookup,
  generateAccessToken,
  generateLongPairingCode,
  generateRefreshToken,
  generateShortPairingCode,
  hashSecret,
  refreshTokenLookup,
  sameSecret,
  verifyPkce,
} from "./tokens";

// Dispositivos emparejados (docs/spec/01-nucleo.md, RF-NUC-153 a RF-NUC-156;
// 03-tenancy-y-seguridad.md, apartado 5.2). Un dispositivo es del USUARIO, no de un hogar:
// no hay `HouseholdContext` y se usa el Kysely sin acotar, con el `userId` del actor a mano
// en cada consulta. Ningún código, *token* ni hash sale de aquí hacia un registro.

/** `lastSeenAt` y `lastIp` se refrescan como mucho cada 5 minutos: no hay una escritura por petición. */
const LAST_SEEN_THROTTLE_MS = 5 * 60_000;

/** Lo que la aplicación dice de sí misma en `X-Fogarr-Client: mobile/1.6.0 (ios; build 57; api 14)`. */
export interface ClientInfo {
  appVersion: string | null;
  appBuild: string | null;
  apiRevision: number | null;
}

export function clientInfoOf(header: string | null): ClientInfo {
  const value = header ?? "";
  const version = /^mobile\/([A-Za-z0-9.+-]{1,40})(?:\s|$)/.exec(value)?.[1] ?? null;
  const build = /\bbuild ([A-Za-z0-9.+-]{1,40})\b/.exec(value)?.[1] ?? null;
  const revision = /\bapi (\d{1,7})\b/.exec(value)?.[1];
  return { appVersion: version, appBuild: build, apiRevision: revision ? Number(revision) : null };
}

async function limit(key: string, rule: RateLimitRule, now: Date): Promise<void> {
  const verdict = await consumeRateLimit(key, rule, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
}

type Trx = Transaction<DB>;

async function recordEvent(
  trx: Trx,
  event: { userId: string; kind: "device.paired" | "device.revoked" | "device.reuseDetected"; deviceId: string; ip: string | null; detail?: Record<string, string>; now: Date },
): Promise<void> {
  await trx
    .insertInto("core_security_event")
    .values({
      id: createId(),
      userId: event.userId,
      kind: event.kind,
      deviceId: event.deviceId,
      ip: event.ip,
      detail: event.detail ? jsonb(event.detail) : null,
      createdAt: event.now,
    })
    .execute();
}

/** Marca como revocados y borra su *token* push. Devuelve los que estaban vivos. */
async function revokeWhere(
  trx: Trx,
  filter: { userId: string; deviceId?: string },
  options: { reason: DeviceRevokedReason; now: Date; ip: string | null },
): Promise<string[]> {
  let query = trx
    .updateTable("core_device")
    .set({ revokedAt: options.now, revokedReason: options.reason, pushToken: null, pushProvider: null, pushTokenUpdatedAt: null, updatedAt: options.now })
    .where("userId", "=", filter.userId)
    .where("revokedAt", "is", null);
  if (filter.deviceId !== undefined) query = query.where("id", "=", filter.deviceId);
  const revoked = await query.returning("id").execute();
  for (const device of revoked) {
    await recordEvent(trx, {
      userId: filter.userId,
      kind: options.reason === "REUSE_DETECTED" ? "device.reuseDetected" : "device.revoked",
      deviceId: device.id,
      ip: options.ip,
      detail: { reason: options.reason },
      now: options.now,
    });
  }
  return revoked.map((device) => device.id);
}

/**
 * Bloquea el hogar `PERSONAL` del dueño ANTES que su dispositivo si el *token* presentado ya no es el
 * vigente: el aviso de reutilización lo referencia, y borrar la cuenta bloquea en ese orden (hogar →
 * dispositivo). Al revés se bloquearían entre sí.
 */
async function lockHomeOfRetiredToken(trx: Trx, hash: string): Promise<void> {
  const owner =
    (await trx.selectFrom("core_device").select("userId").where("prevRefreshTokenHash", "=", hash).executeTakeFirst()) ??
    (await trx.selectFrom("core_device_refresh_history as h").innerJoin("core_device as d", "d.id", "h.deviceId").select("d.userId").where("h.tokenHash", "=", hash).executeTakeFirst());
  if (!owner) return;
  await trx
    .selectFrom("core_household")
    .select("id")
    .where("type", "=", "PERSONAL")
    .where("id", "in", (eb) => eb.selectFrom("core_member").select("householdId").where("userId", "=", owner.userId).where("status", "=", "ACTIVE"))
    .orderBy("id")
    .forKeyShare()
    .execute();
}

/**
 * Avisa a su dueño de que se ha presentado un *token* ya usado (RF-NUC-172), en la transacción que
 * desvincula el dispositivo. Va a su hogar `PERSONAL`, donde no hay nadie más, y sin *token* ni IP.
 * Nunca impide desvincular: sin hogar personal, o si el aviso falla, solo se registra.
 */
async function notifyTokenReused(trx: Trx, device: { id: string; userId: string }, now: Date): Promise<void> {
  const personal = await trx
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .innerJoin("core_device as d", "d.userId", "m.userId")
    .select(["m.id as memberId", "m.householdId", "d.name as deviceName"])
    .where("m.userId", "=", device.userId)
    .where("d.id", "=", device.id)
    .where("m.status", "=", "ACTIVE")
    .where("h.type", "=", "PERSONAL")
    .executeTakeFirst();
  if (!personal) {
    logger.warn({ userId: device.userId }, "credencial de dispositivo reutilizada: la cuenta no tiene hogar personal donde avisar");
    return;
  }
  const db = tenantDb(trx, personal.householdId);
  try {
    // Con punto de retorno: un error de SQL dejaría inservible la transacción que revoca.
    await db.savepoint(() =>
      notifyFrom(
        { householdId: personal.householdId, db, actorMemberId: null, now, rootDb: trx },
        {
          type: "core.account.deviceTokenReused",
          recipients: [personal.memberId],
          titleKey: "core.notifications.deviceTokenReused.title",
          bodyKey: "core.notifications.deviceTokenReused.body",
          params: { device: personal.deviceName },
          ref: { moduleId: "core", entityType: "account", entityId: "security" },
          dedupeKey: `core.account.deviceTokenReused:${device.id}`,
        },
      ),
    );
  } catch (err) {
    logger.error({ err, userId: device.userId }, "no se ha podido avisar de una credencial de dispositivo reutilizada");
  }
}

/**
 * Desvincula TODOS los dispositivos de un usuario dentro de la transacción de quien llama
 * (cambio y restablecimiento de contraseña, desactivación de la cuenta). Devuelve cuántos estaban vivos.
 */
export async function revokeUserDevices(trx: Trx, userId: string, options: { reason: DeviceRevokedReason; now: Date; ip: string | null }): Promise<number> {
  return (await revokeWhere(trx, { userId }, options)).length;
}

/**
 * Desvincula UN dispositivo de ese usuario en la transacción de quien llama. `null` si no es suyo;
 * `revoked: false` si ya estaba desvinculado, y entonces no cambia nada.
 */
export async function revokeUserDevice(
  trx: Trx,
  target: { userId: string; deviceId: string },
  options: { reason: DeviceRevokedReason; now: Date; ip: string | null },
): Promise<{ name: string; revoked: boolean } | null> {
  const own = await trx.selectFrom("core_device").select("name").where("id", "=", target.deviceId).where("userId", "=", target.userId).forUpdate().executeTakeFirst();
  if (!own) return null;
  return { name: own.name, revoked: (await revokeWhere(trx, target, options)).length > 0 };
}

/**
 * Anula los códigos de emparejamiento sin canjear de un usuario. Va ANTES de `revokeUserDevices`:
 * espera a un canje a medias, y así el dispositivo que acaba de nacer también queda revocado.
 */
export async function deletePendingPairings(trx: Trx, userId: string): Promise<void> {
  await trx.deleteFrom("core_device_pairing").where("userId", "=", userId).where("consumedAt", "is", null).execute();
}

// ------------------------------------------------------------------ Códigos de emparejamiento

export interface CreatePairingOptions {
  /** `FOGARR_DEVICE_PAIRING`. */
  pairingEnabled: boolean;
  /** `FOGARR_URL` sin barra final. */
  publicUrl: string;
  now: Date;
}

/**
 * Crea un código de emparejamiento de un solo uso (`contract.core.devices.createPairing`).
 *
 *  - Solo con SESIÓN WEB: ni un dispositivo ni una clave de API emparejan otros dispositivos.
 *  - El código queda ligado al usuario de la sesión: quien lo canjee será ese usuario.
 *  - Flujo A (`/pair`): lleva el reto PKCE y el nombre y la plataforma que el usuario ha
 *    visto y aprobado. Flujo B (QR): sin nada; un código nuevo anula los anteriores sin
 *    canjear del mismo usuario (solo vale el que está en pantalla).
 *  - Se guarda el sha256 del código; el texto en claro solo existe en esta respuesta.
 */
export async function createPairing(actor: Actor, input: PairingCreateInput, options: CreatePairingOptions): Promise<PairingCreated> {
  if (!isWebSession(actor)) throw new ForbiddenError("Emparejar un dispositivo exige una sesión web");
  if (!options.pairingEnabled) throw new FeatureDisabledError("El emparejamiento está desactivado en esta instancia");
  const { now } = options;
  const { userId } = actor;
  await limit(`pairing-create:${userId}`, PAIRING_CREATE_RULE, now);

  const withPkce = input.codeChallenge !== undefined;
  const code = withPkce ? generateLongPairingCode() : generateShortPairingCode();
  const expiresAt = new Date(now.getTime() + PAIRING_CODE_TTL_MS);
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const user = await trx.selectFrom("core_user").select(["id", "isGuest", "disabledAt"]).where("id", "=", userId).executeTakeFirst();
      // Los invitados no emparejan (usan la web); una cuenta desactivada, tampoco.
      if (!user || user.isGuest || user.disabledAt !== null) throw new ForbiddenError("Esta cuenta no puede emparejar dispositivos");
      if (!withPkce) {
        await trx.deleteFrom("core_device_pairing").where("userId", "=", userId).where("codeChallenge", "is", null).where("consumedAt", "is", null).execute();
      }
      await trx
        .insertInto("core_device_pairing")
        .values({
          id: createId(),
          codeHash: code.hash,
          userId,
          codeChallenge: input.codeChallenge ?? null,
          deviceName: input.deviceName ?? null,
          platform: input.platform ?? null,
          expiresAt,
          createdAt: now,
        })
        .execute();
    });
  return { code: code.value, expiresAt: instantFromDb(expiresAt), serverUrl: options.publicUrl };
}

// ------------------------------------------------------------------ Credenciales

export interface TokenOptions {
  pairingEnabled: boolean;
  clientIp: string | null;
  /** Cabecera `X-Fogarr-Client` de la petición. */
  client: ClientInfo;
  now: Date;
}

const invalidCode = () => new DeniedError("PAIRING_CODE_INVALID", "El código no es válido o ha caducado");

interface IssuedTokens {
  access: { value: string; hash: string };
  refresh: { value: string; hash: string };
  accessTokenExpiresAt: Date;
}

function issueTokens(now: Date): IssuedTokens {
  return { access: generateAccessToken(), refresh: generateRefreshToken(), accessTokenExpiresAt: new Date(now.getTime() + DEVICE_ACCESS_TOKEN_TTL_MS) };
}

const USER_COLUMNS = ["id", "name", "email", "locale", "isGuest", "disabledAt"] as const;

function credentialsOf(deviceId: string, tokens: IssuedTokens, user: { id: string; name: string; email: string | null; locale: string | null }): DeviceCredentials {
  return {
    deviceId,
    accessToken: tokens.access.value,
    accessTokenExpiresAt: instantFromDb(tokens.accessTokenExpiresAt),
    refreshToken: tokens.refresh.value,
    user: { id: user.id, name: user.name, email: user.email, locale: user.locale },
  };
}

/** `contract.core.devices.token`: canjea un código de emparejamiento o renueva las credenciales. */
export function exchangeToken(input: DeviceTokenInput, options: TokenOptions): Promise<DeviceCredentials> {
  return input.grant === "pairing_code" ? redeemPairingCode(input, options) : refreshDevice(input.refreshToken, options);
}

/**
 * Canjea un código de emparejamiento por las credenciales de un dispositivo nuevo
 * (RF-NUC-153 a RF-NUC-155).
 *
 *  - Un solo uso: el código se marca como consumido con un `UPDATE … WHERE consumedAt IS
 *    NULL` dentro de la transacción; de dos canjes simultáneos, el segundo espera y ya no
 *    encuentra fila.
 *  - Con reto PKCE (flujo A) hace falta el verificador que lo produce (S256). Un canje con
 *    el verificador incorrecto o sin él QUEMA el código: quien lo ha interceptado no tiene
 *    más intentos y la aplicación legítima vuelve a empezar.
 *  - El dispositivo es del usuario que creó el código, y en el flujo A lleva el nombre y la
 *    plataforma que ese usuario aprobó, no los que diga quien canjea.
 *  - Un código desconocido, mal formado, caducado, ya usado o con PKCE fallido responde lo
 *    mismo: 403 `PAIRING_CODE_INVALID`.
 */
async function redeemPairingCode(input: Extract<DeviceTokenInput, { grant: "pairing_code" }>, options: TokenOptions): Promise<DeviceCredentials> {
  const { now, clientIp, client } = options;
  if (!options.pairingEnabled) throw new FeatureDisabledError("El emparejamiento está desactivado en esta instancia");
  await limit(`pairing-redeem:${clientKey(clientIp)}`, PAIRING_REDEEM_RULE, now);

  const code = normalizePairingCode(input.code);
  if (code === null) throw invalidCode();
  const codeHash = hashSecret(code);
  const info: DeviceInfo = input.device ?? {};

  const result = await getRootDb()
    .transaction()
    .execute(async (trx): Promise<DeviceCredentials | null> => {
      const pairing = await trx
        .updateTable("core_device_pairing")
        .set({ consumedAt: now })
        .where("codeHash", "=", codeHash)
        .where("consumedAt", "is", null)
        .where("expiresAt", ">", now)
        .returning(["id", "codeHash", "userId", "codeChallenge", "deviceName", "platform"])
        .executeTakeFirst();
      // Nada que deshacer: no se ha tocado ninguna fila.
      if (!pairing || !sameSecret(pairing.codeHash, codeHash)) throw invalidCode();

      let name: string | undefined;
      let platform: DevicePlatform | undefined;
      if (pairing.codeChallenge !== null) {
        // `null` y no una excepción: la transacción se CONFIRMA y el código queda consumido.
        if (!verifyPkce(pairing.codeChallenge, input.codeVerifier)) return null;
        name = pairing.deviceName ?? undefined;
        platform = pairing.platform ?? undefined;
      } else {
        name = info.name;
        platform = info.platform;
      }
      // Fallo de quien llama, no del código: la excepción deshace el consumo.
      if (!name || !platform) throw new ValidationError("Faltan el nombre y la plataforma del dispositivo");

      const user = await trx.selectFrom("core_user").select(USER_COLUMNS).where("id", "=", pairing.userId).executeTakeFirst();
      if (!user || user.isGuest || user.disabledAt !== null) return null;

      const deviceId = createId();
      const tokens = issueTokens(now);
      await trx
        .insertInto("core_device")
        .values({
          id: deviceId,
          userId: user.id,
          name,
          platform,
          appVersion: info.appVersion ?? client.appVersion ?? "desconocida",
          appBuild: info.appBuild ?? client.appBuild,
          osVersion: info.osVersion ?? null,
          apiRevision: info.apiRevision ?? client.apiRevision ?? 0,
          accessTokenHash: tokens.access.hash,
          accessTokenExpiresAt: tokens.accessTokenExpiresAt,
          refreshTokenHash: tokens.refresh.hash,
          locale: info.locale ?? null,
          lastSeenAt: now,
          lastIp: clientIp,
          createdAt: now,
          updatedAt: now,
        })
        .execute();
      await recordEvent(trx, { userId: user.id, kind: "device.paired", deviceId, ip: clientIp, detail: { flow: pairing.codeChallenge !== null ? "pkce" : "qr" }, now });
      return credentialsOf(deviceId, tokens, user);
    });
  if (result === null) throw invalidCode();
  return result;
}

type RefreshOutcome = { kind: "ok"; credentials: DeviceCredentials } | { kind: "unknown" } | { kind: "revoked" };

/**
 * Renueva las credenciales con el *token* de refresco, que ROTA en cada uso (RF-NUC-155).
 *
 *  - El vigente: se emite un par nuevo y el presentado pasa a «anterior», válido 60 segundos
 *    más por si la respuesta se pierde por el camino.
 *  - El anterior, dentro de esos 60 segundos: se emite otro par nuevo (el de la respuesta
 *    perdida deja de valer). La ventana no se alarga.
 *  - El anterior fuera de plazo, o cualquiera más antiguo (`core_device_refresh_history`):
 *    es una reutilización; el dispositivo queda revocado (`REUSE_DETECTED`) y se avisa a su dueño
 *    en la misma transacción (RF-NUC-172).
 *  - Uno desconocido: 401 `UNAUTHORIZED`. Un dispositivo revocado, de una cuenta desactivada
 *    o con 90 días sin uso: 401 `DEVICE_REVOKED`.
 *
 * La fila del dispositivo se bloquea (`FOR UPDATE`): dos renovaciones simultáneas se ponen
 * en fila. Las revocaciones se CONFIRMAN antes de responder el error.
 */
async function refreshDevice(refreshToken: string, options: TokenOptions): Promise<DeviceCredentials> {
  const { now, clientIp, client } = options;
  await limit(`device-refresh:${clientKey(clientIp)}`, DEVICE_REFRESH_RULE, now);
  const hash = refreshTokenLookup(refreshToken);
  if (hash === null) throw new UnauthorizedError("Credencial no válida");

  const outcome = await getRootDb()
    .transaction()
    .execute(async (trx): Promise<RefreshOutcome> => {
      await lockHomeOfRetiredToken(trx, hash);
      const device = await trx
        .selectFrom("core_device")
        .select(["id", "userId", "refreshTokenHash", "prevRefreshTokenHash", "prevRefreshValidUntil", "revokedAt", "lastSeenAt", "createdAt"])
        .where((eb) => eb.or([eb("refreshTokenHash", "=", hash), eb("prevRefreshTokenHash", "=", hash)]))
        .forUpdate()
        .executeTakeFirst();

      if (!device) {
        // ¿Un *token* que ya salió de la ventana de gracia? Entonces alguien guarda uno viejo.
        const retired = await trx
          .selectFrom("core_device_refresh_history as h")
          .innerJoin("core_device as d", "d.id", "h.deviceId")
          .select(["d.id", "d.userId"])
          .where("h.tokenHash", "=", hash)
          .executeTakeFirst();
        if (!retired) return { kind: "unknown" };
        const revoked = await revokeWhere(trx, { userId: retired.userId, deviceId: retired.id }, { reason: "REUSE_DETECTED", now, ip: clientIp });
        // Ya estaba desvinculado: ni se anota ni se avisa otra vez.
        if (revoked.length > 0) await notifyTokenReused(trx, retired, now);
        return { kind: "revoked" };
      }
      if (device.revokedAt !== null) return { kind: "revoked" };

      const revoke = async (reason: DeviceRevokedReason): Promise<RefreshOutcome> => {
        await revokeWhere(trx, { userId: device.userId, deviceId: device.id }, { reason, now, ip: clientIp });
        if (reason === "REUSE_DETECTED") await notifyTokenReused(trx, device, now);
        return { kind: "revoked" };
      };
      const user = await trx.selectFrom("core_user").select(USER_COLUMNS).where("id", "=", device.userId).executeTakeFirst();
      if (!user || user.disabledAt !== null) return revoke("USER_DISABLED");
      const lastUse = (device.lastSeenAt ?? device.createdAt).getTime();
      if (lastUse + DEVICE_IDLE_TTL_MS <= now.getTime()) return revoke("EXPIRED");

      const isCurrent = sameSecret(device.refreshTokenHash, hash);
      const tokens = issueTokens(now);
      const common = {
        accessTokenHash: tokens.access.hash,
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        refreshTokenHash: tokens.refresh.hash,
        lastSeenAt: now,
        lastIp: clientIp,
        updatedAt: now,
        // La aplicación puede haberse actualizado desde el emparejamiento.
        ...(client.appVersion ? { appVersion: client.appVersion } : {}),
        ...(client.appBuild ? { appBuild: client.appBuild } : {}),
        ...(client.apiRevision !== null ? { apiRevision: client.apiRevision } : {}),
      };
      if (isCurrent) {
        if (device.prevRefreshTokenHash !== null) {
          await trx
            .insertInto("core_device_refresh_history")
            .values({ tokenHash: device.prevRefreshTokenHash, deviceId: device.id, retiredAt: now })
            .onConflict((conflict) => conflict.column("tokenHash").doNothing())
            .execute();
        }
        await trx
          .updateTable("core_device")
          .set({ ...common, prevRefreshTokenHash: hash, prevRefreshValidUntil: new Date(now.getTime() + DEVICE_REFRESH_GRACE_MS) })
          .where("id", "=", device.id)
          .execute();
        return { kind: "ok", credentials: credentialsOf(device.id, tokens, user) };
      }
      // Es el anterior: vale solo dentro de su ventana de gracia.
      if (device.prevRefreshValidUntil === null || device.prevRefreshValidUntil.getTime() < now.getTime()) return revoke("REUSE_DETECTED");
      await trx.updateTable("core_device").set(common).where("id", "=", device.id).execute();
      return { kind: "ok", credentials: credentialsOf(device.id, tokens, user) };
    });

  if (outcome.kind === "unknown") throw new UnauthorizedError("Credencial no válida");
  if (outcome.kind === "revoked") throw new DeviceRevokedError("Dispositivo desvinculado");
  return outcome.credentials;
}

// ------------------------------------------------------------------ Validación por petición

export type DeviceAccess = { ok: true; userId: string; deviceId: string } | { ok: false; reason: "invalid" | "revoked" };

/**
 * Valida un *token* de acceso EN CADA PETICIÓN contra `core_device` (lo llama `resolveActor`):
 * no hay JWT ni caché, así que revocar es inmediato. Distingue solo dos fallos: `revoked`
 * (la aplicación borra sus datos) e `invalid` (desconocido, mal formado o caducado: la
 * aplicación renueva). Una cuenta desactivada deja revocado el dispositivo en ese momento.
 */
export async function resolveDeviceAccess(token: string, options: { now: Date; clientIp: string | null }): Promise<DeviceAccess> {
  const hash = accessTokenLookup(token);
  if (hash === null) return { ok: false, reason: "invalid" };
  const { now, clientIp } = options;
  const root = getRootDb();
  const device = await root
    .selectFrom("core_device as d")
    .innerJoin("core_user as u", "u.id", "d.userId")
    .select(["d.id", "d.userId", "d.accessTokenHash", "d.accessTokenExpiresAt", "d.revokedAt", "d.lastSeenAt", "u.disabledAt", "u.isGuest"])
    .where("d.accessTokenHash", "=", hash)
    .executeTakeFirst();
  if (!device || !sameSecret(device.accessTokenHash, hash)) return { ok: false, reason: "invalid" };
  if (device.revokedAt !== null) return { ok: false, reason: "revoked" };
  if (device.disabledAt !== null || device.isGuest) {
    await root.transaction().execute((trx) => revokeWhere(trx, { userId: device.userId, deviceId: device.id }, { reason: "USER_DISABLED", now, ip: clientIp }));
    return { ok: false, reason: "revoked" };
  }
  if (device.accessTokenExpiresAt.getTime() <= now.getTime()) return { ok: false, reason: "invalid" };
  if (device.lastSeenAt === null || device.lastSeenAt.getTime() + LAST_SEEN_THROTTLE_MS <= now.getTime()) {
    await root.updateTable("core_device").set({ lastSeenAt: now, lastIp: clientIp }).where("id", "=", device.id).where("revokedAt", "is", null).execute();
  }
  return { ok: true, userId: device.userId, deviceId: device.id };
}

// ------------------------------------------------------------------ Lista y revocación

function requireUser(actor: Actor): string {
  if (actor.kind !== "user" || !actor.userId) throw new ForbiddenError("Los dispositivos son de una cuenta de usuario");
  return actor.userId;
}

/** Mis dispositivos vivos, el más reciente primero (`contract.core.devices.list`). Nunca *tokens* ni hashes. */
export async function listDevices(actor: Actor): Promise<{ items: Device[]; nextCursor: null }> {
  const userId = requireUser(actor);
  const rows = await getRootDb()
    .selectFrom("core_device")
    .select(["id", "name", "platform", "appVersion", "lastSeenAt", "createdAt", "pushToken"])
    .where("userId", "=", userId)
    .where("revokedAt", "is", null)
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .execute();
  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      platform: row.platform,
      appVersion: row.appVersion,
      lastSeenAt: instantFromDb(row.lastSeenAt),
      createdAt: instantFromDb(row.createdAt),
      pushEnabled: row.pushToken !== null,
      current: row.id === actor.deviceId,
    })),
    nextCursor: null,
  };
}

/** ¿Tiene esta persona algún dispositivo sin desvincular? */
export async function hasDevices(userId: string): Promise<boolean> {
  const row = await getRootDb().selectFrom("core_device").select("id").where("userId", "=", userId).where("revokedAt", "is", null).limit(1).executeTakeFirst();
  return row !== undefined;
}

/**
 * Desvincula uno de MIS dispositivos (`contract.core.devices.remove`). El de otra persona
 * no existe (404). Repetirlo sobre uno ya desvinculado no cambia nada.
 */
export async function removeDevice(actor: Actor, deviceId: string, options: { now: Date; clientIp: string | null }): Promise<DeviceRemoveOutput> {
  const userId = requireUser(actor);
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const own = await revokeUserDevice(trx, { userId, deviceId }, { reason: "USER", now: options.now, ip: options.clientIp });
      if (!own) throw new NotFoundError("Dispositivo no encontrado");
    });
  return { id: deviceId, revoked: true };
}

/** «Desvincular este dispositivo» (`contract.core.devices.removeCurrent`): solo con credencial de dispositivo. */
export function removeCurrentDevice(actor: Actor, options: { now: Date; clientIp: string | null }): Promise<DeviceRemoveOutput> {
  if (actor.deviceId === null) throw new ForbiddenError("Esta petición no llega desde un dispositivo");
  return removeDevice(actor, actor.deviceId, options);
}

// ------------------------------------------------------------------ *Token* push

export interface PushTokenOptions {
  /** `FOGARR_PUSH`: con `off` no se guarda ningún *token* (no se va a usar). */
  pushEnabled: boolean;
  now: Date;
}

/**
 * Registra el *token* push de ESTE dispositivo (`contract.core.devices.setPushToken`,
 * RF-NUC-91 a). Solo con credencial de dispositivo: ni la web ni una clave de API lo tocan.
 *
 *  - El *token* es SECRETO: se guarda para enviar y nunca se devuelve ni se registra.
 *  - Un *token* identifica una instalación de la aplicación: si otra fila de `core_device`
 *    (un emparejamiento anterior del mismo móvil, quizá de otra cuenta) lo tenía, se le
 *    quita. Así ningún aviso llega dos veces ni a quien ya no usa ese móvil.
 *  - Repetirlo con el mismo *token* es inocuo; con otro, lo sustituye (la aplicación lo
 *    renueva cuando el sistema lo cambia).
 */
export async function setPushToken(actor: Actor, token: string, options: PushTokenOptions): Promise<{ pushEnabled: boolean }> {
  if (actor.deviceId === null || actor.kind !== "user" || !actor.userId) throw new ForbiddenError("Esta petición no llega desde un dispositivo");
  if (!options.pushEnabled) throw new FeatureDisabledError("Las notificaciones push están desactivadas en esta instancia");
  const { deviceId, userId } = actor;
  const { now } = options;
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const own = await trx
        .selectFrom("core_device")
        .select(["id", "pushToken"])
        .where("id", "=", deviceId)
        .where("userId", "=", userId)
        .where("revokedAt", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!own) throw new NotFoundError("Dispositivo no encontrado");
      await trx
        .updateTable("core_device")
        .set({ pushToken: null, pushProvider: null, pushTokenUpdatedAt: null, updatedAt: now })
        .where("pushToken", "=", token)
        .where("id", "<>", deviceId)
        .execute();
      if (own.pushToken === token) return;
      await trx.updateTable("core_device").set({ pushToken: token, pushProvider: "EXPO", pushTokenUpdatedAt: now, updatedAt: now }).where("id", "=", deviceId).execute();
    });
  return { pushEnabled: true };
}

/**
 * Borra el *token* push de ESTE dispositivo (`contract.core.devices.clearPushToken`): el
 * usuario desactiva los avisos en «Este dispositivo». Solo con credencial de dispositivo.
 * Funciona también con `FOGARR_PUSH=off` y repetirlo es inocuo.
 */
export async function clearPushToken(actor: Actor, options: { now: Date }): Promise<{ pushEnabled: boolean }> {
  if (actor.deviceId === null || actor.kind !== "user" || !actor.userId) throw new ForbiddenError("Esta petición no llega desde un dispositivo");
  await getRootDb()
    .updateTable("core_device")
    .set({ pushToken: null, pushProvider: null, pushTokenUpdatedAt: null, updatedAt: options.now })
    .where("id", "=", actor.deviceId)
    .where("userId", "=", actor.userId)
    .where("pushToken", "is not", null)
    .execute();
  return { pushEnabled: false };
}

// ------------------------------------------------------------------ Limpieza

export interface DeviceCleanupResult {
  pairings: number;
  idleDevices: number;
  refreshHistory: number;
}

/**
 * Limpieza horaria (`core.maintenance.cleanup`): borra los códigos de emparejamiento
 * vencidos (ya no sirven, consumidos o no), revoca los dispositivos con 90 días sin uso
 * (`EXPIRED`) y borra el historial de *tokens* de refresco de más de 90 días.
 */
export async function cleanupDevices(now: Date): Promise<DeviceCleanupResult> {
  const root = getRootDb();
  const idleBefore = new Date(now.getTime() - DEVICE_IDLE_TTL_MS);
  const pairings = (await root.deleteFrom("core_device_pairing").where("expiresAt", "<", now).returning("id").execute()).length;
  const idleDevices = await root.transaction().execute(async (trx) => {
    const idle = await trx
      .selectFrom("core_device")
      .select(["id", "userId"])
      .where("revokedAt", "is", null)
      .where((eb) => eb.or([eb("lastSeenAt", "<", idleBefore), eb.and([eb("lastSeenAt", "is", null), eb("createdAt", "<", idleBefore)])]))
      .forUpdate()
      .execute();
    for (const device of idle) await revokeWhere(trx, { userId: device.userId, deviceId: device.id }, { reason: "EXPIRED", now, ip: null });
    return idle.length;
  });
  const refreshHistory = (await root.deleteFrom("core_device_refresh_history").where("retiredAt", "<", idleBefore).returning("tokenHash").execute()).length;
  return { pairings, idleDevices, refreshHistory };
}
