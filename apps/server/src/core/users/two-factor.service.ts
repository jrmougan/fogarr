import type { Transaction } from "kysely";
import type {
  AccountSecurity,
  RecoveryCodesOutput,
  TwoFactorConfirmInput,
  TwoFactorConfirmOutput,
  TwoFactorDisableOutput,
  TwoFactorProofInput,
  TwoFactorStartInput,
  TwoFactorStartOutput,
} from "@fogarr/core/contract";
import { DeniedError, ForbiddenError, PolicyError, RateLimitedError, UnauthorizedError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { accountIdOf, SSO_PROVIDER_ID, type TwoFactorCrypto } from "@/core/auth";
import { jsonb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { isWebSession, type Actor } from "@/core/kernel";
import { consumeRateLimit, TWO_FACTOR_MANAGE_RULE } from "@/core/rate-limit";
import { lockUser } from "./lock-user";

// Gestión del segundo factor (RF-NUC-15). El segundo PASO del inicio de sesión no está aquí:
// lo lleva el plugin de Better Auth (`@/core/auth`), que lee las filas que escribe este servicio.
//
// Los dispositivos y las claves de API que ya existían NO se revocan al activarlo: tienen su
// propia credencial, se crearon con una sesión web y se revocan desde su pantalla.

/** Un secreto sin confirmar deja de poder activarse a los 15 minutos. */
export const TWO_FACTOR_PENDING_MS = 15 * 60_000;

export interface TwoFactorOptions {
  crypto: TwoFactorCrypto;
  verifyPassword(hash: string, password: string): Promise<boolean>;
  hashPassword(password: string): Promise<string>;
  clientIp: string | null;
  now: Date;
}

type Trx = Transaction<DB>;

const invalidCode = () => new DeniedError("TWO_FACTOR_CODE_INVALID", "El código no es correcto o ya se ha usado");
const notEnabled = () => new PolicyError("TWO_FACTOR_NOT_ENABLED", "El segundo factor no está activo");
const alreadyEnabled = () => new PolicyError("TWO_FACTOR_ALREADY_ENABLED", "El segundo factor ya está activo");

function webUserId(actor: Actor): string {
  if (!isWebSession(actor)) throw new ForbiddenError("La seguridad de la cuenta exige una sesión web");
  return actor.userId;
}

/**
 * Un ÚNICO contador por usuario para las cuatro operaciones, y cuenta también los aciertos: con
 * una sesión robada no se pueden probar contraseñas ni códigos repartiéndolos entre rutas.
 */
async function limitAttempts(userId: string, now: Date): Promise<void> {
  const verdict = await consumeRateLimit(`two-factor-manage:${userId}`, TWO_FACTOR_MANAGE_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
}

const passwordHashOf = async (userId: string) =>
  (await getRootDb().selectFrom("core_account").select("password").where("userId", "=", userId).where("providerId", "=", "credential").executeTakeFirst())?.password ?? null;

/** Hash con el que se «verifica» en una cuenta sin contraseña: cuesta lo mismo y falla siempre. */
let fillerHash: Promise<string> | null = null;

async function requirePassword(hash: string | null, password: string, options: TwoFactorOptions): Promise<void> {
  fillerHash ??= options.hashPassword("fogarr-sin-contraseña");
  const valid = await options.verifyPassword(hash ?? (await fillerHash), password);
  if (!hash || !valid) throw new DeniedError("PASSWORD_INCORRECT", "La contraseña actual no es correcta");
}

async function recordEvent(
  trx: Trx,
  event: {
    userId: string;
    kind: "twoFactor.enabled" | "twoFactor.disabled" | "twoFactor.recoveryCodesRegenerated";
    ip: string | null;
    detail?: Record<string, string>;
    now: Date;
  },
): Promise<void> {
  await trx
    .insertInto("core_security_event")
    .values({ id: createId(), userId: event.userId, kind: event.kind, ip: event.ip, detail: event.detail ? jsonb(event.detail) : null, createdAt: event.now })
    .execute();
}

/**
 * Borra los inicios de sesión a medias del usuario (contraseña aceptada, segundo paso
 * pendiente), con sus contadores de intentos. También lo llaman el cambio y el
 * restablecimiento de la contraseña: esos retos se abrieron con la anterior.
 */
export async function deletePendingChallenges(trx: Trx, userId: string): Promise<void> {
  const challenges = await trx.deleteFrom("core_verification").where("value", "=", userId).where("identifier", "like", "2fa-%").returning("identifier").execute();
  if (challenges.length === 0) return;
  await trx
    .deleteFrom("core_verification")
    .where(
      "identifier",
      "in",
      challenges.map(({ identifier }) => `2fa-attempts-${identifier}`),
    )
    .execute();
}

/** Qué protege la cuenta del actor (`contract.core.me.security`). Nunca devuelve secretos. */
export async function getAccountSecurity(actor: Actor, options: { ssoIssuer: string | null; now: Date }): Promise<AccountSecurity> {
  const userId = webUserId(actor);
  const { ssoIssuer } = options;
  const root = getRootDb();
  const accounts = await root.selectFrom("core_account").select(["providerId", "accountId", "password"]).where("userId", "=", userId).execute();
  const factor = await root.selectFrom("core_two_factor").select("backupCodes").where("userId", "=", userId).where("verified", "=", true).executeTakeFirst();
  const user = await root.selectFrom("core_user").select(["email", "emailVerified"]).where("id", "=", userId).executeTakeFirst();
  const change = await root.selectFrom("core_account_email").select("address").where("userId", "=", userId).where("kind", "=", "CHANGE").where("expiresAt", ">", options.now).executeTakeFirst();
  return {
    hasPassword: accounts.some((account) => account.providerId === "credential" && account.password !== null),
    twoFactor: { enabled: factor !== undefined, recoveryCodesLeft: factor ? (JSON.parse(factor.backupCodes) as string[]).length : 0 },
    sso: {
      available: ssoIssuer !== null,
      // Un vínculo con un emisor anterior no cuenta: con él ya no se puede entrar.
      linked: ssoIssuer !== null && accounts.some((account) => account.providerId === SSO_PROVIDER_ID && account.accountId.startsWith(accountIdOf(ssoIssuer, ""))),
    },
    email: { address: user?.email ?? null, verified: user?.email != null && user.emailVerified, pendingAddress: change?.address ?? null },
  };
}

/**
 * Genera un secreto SIN confirmar (`contract.core.twoFactor.start`): hasta `confirm` no protege
 * nada ni cambia el inicio de sesión. Empezar de nuevo sustituye al anterior, pero el `WHERE` del
 * upsert impide pisar uno ya activo aunque se confirme a la vez.
 */
export async function startTwoFactor(actor: Actor, input: TwoFactorStartInput, options: TwoFactorOptions): Promise<TwoFactorStartOutput> {
  const userId = webUserId(actor);
  const { crypto, now } = options;
  await limitAttempts(userId, now);
  const passwordHash = await passwordHashOf(userId);
  if (!passwordHash) throw new PolicyError("PASSWORD_NOT_SET", "Esta cuenta no tiene contraseña");
  await requirePassword(passwordHash, input.password, options);

  const root = getRootDb();
  const user = await root.selectFrom("core_user").select(["email", "name"]).where("id", "=", userId).executeTakeFirstOrThrow();
  const created = crypto.newSecret(user.email ?? user.name);
  const pending = {
    secret: await crypto.encryptSecret(created.secret),
    backupCodes: "[]",
    verified: false,
    failedVerificationCount: 0,
    lockedUntil: null,
    lastUsedStep: null,
    updatedAt: now,
  };
  const stored = await root
    .insertInto("core_two_factor")
    .values({ id: createId(), userId, ...pending, createdAt: now })
    .onConflict((conflict) => conflict.column("userId").doUpdateSet(pending).where("core_two_factor.verified", "=", false))
    .returning("id")
    .executeTakeFirst();
  if (!stored) throw alreadyEnabled();
  return { secret: created.base32, otpauthUri: created.otpauthUri };
}

/**
 * Activa el segundo factor con un código del secreto pendiente
 * (`contract.core.twoFactor.confirm`). En UNA transacción con la fila bloqueada: queda activo,
 * el código usado ya no sirve para entrar, nacen los códigos de recuperación y se cierran las
 * DEMÁS sesiones del usuario, que se abrieron sin segundo factor.
 */
export async function confirmTwoFactor(
  actor: Actor,
  input: TwoFactorConfirmInput,
  options: TwoFactorOptions & { sessionId: string | null },
): Promise<TwoFactorConfirmOutput> {
  const userId = webUserId(actor);
  const { crypto, now, sessionId } = options;
  if (!sessionId) throw new ForbiddenError("Activar el segundo factor exige una sesión web");
  await limitAttempts(userId, now);

  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      const row = await trx
        .selectFrom("core_two_factor")
        .select(["id", "secret", "updatedAt"])
        .where("userId", "=", userId)
        .where("verified", "=", false)
        .forUpdate()
        .executeTakeFirst();
      if (!row || now.getTime() - row.updatedAt.getTime() >= TWO_FACTOR_PENDING_MS) {
        throw new PolicyError("TWO_FACTOR_NOT_STARTED", "No hay ninguna activación pendiente");
      }
      const step = crypto.matchTotpStep(await crypto.decryptSecret(row.secret), input.code, now);
      if (step === null) throw invalidCode();

      if ((await lockUser(trx, userId))?.disabledAt !== null) throw new UnauthorizedError("La cuenta está desactivada");

      const recovery = crypto.newRecoveryCodes(userId);
      await trx
        .updateTable("core_two_factor")
        .set({ verified: true, lastUsedStep: step, backupCodes: recovery.stored, updatedAt: now })
        .where("id", "=", row.id)
        .execute();
      await trx.updateTable("core_user").set({ twoFactorEnabled: true, updatedAt: now }).where("id", "=", userId).execute();
      const closed = await trx.deleteFrom("core_session").where("userId", "=", userId).where("id", "!=", sessionId).returning("id").execute();
      await recordEvent(trx, { userId, kind: "twoFactor.enabled", ip: options.clientIp, now });
      return { recoveryCodes: recovery.codes, revokedSessions: closed.length };
    });
}

/**
 * Comprueba la contraseña Y un código (TOTP sin usar, o uno de recuperación) y ejecuta `change`
 * en la misma transacción, con la fila bloqueada: dos peticiones con el mismo código van en fila
 * y la segunda ya lo encuentra gastado.
 */
async function withProof<T>(
  actor: Actor,
  input: TwoFactorProofInput,
  options: TwoFactorOptions,
  change: (trx: Trx, factor: { id: string; userId: string; method: "totp" | "recoveryCode" }) => Promise<T>,
): Promise<T> {
  const userId = webUserId(actor);
  const { crypto, now } = options;
  await limitAttempts(userId, now);
  await requirePassword(await passwordHashOf(userId), input.password, options);

  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      const row = await trx
        .selectFrom("core_two_factor")
        .select(["id", "secret", "backupCodes", "lastUsedStep"])
        .where("userId", "=", userId)
        .where("verified", "=", true)
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw notEnabled();
      const step = crypto.matchTotpStep(await crypto.decryptSecret(row.secret), input.code, now);
      if (step !== null) {
        if (row.lastUsedStep !== null && row.lastUsedStep >= step) throw invalidCode();
        await trx.updateTable("core_two_factor").set({ lastUsedStep: step, updatedAt: now }).where("id", "=", row.id).execute();
        return change(trx, { id: row.id, userId, method: "totp" });
      }
      // El de recuperación no hace falta tacharlo: las dos operaciones acaban con la lista entera.
      if (!crypto.readRecoveryCodes(row.backupCodes).includes(crypto.hashRecoveryCode(userId, input.code))) throw invalidCode();
      return change(trx, { id: row.id, userId, method: "recoveryCode" });
    });
}

/** Quita el segundo factor (`contract.core.twoFactor.disable`): con la contraseña sola no basta. */
export async function disableTwoFactor(actor: Actor, input: TwoFactorProofInput, options: TwoFactorOptions): Promise<TwoFactorDisableOutput> {
  const { now } = options;
  return withProof(actor, input, options, async (trx, { id, userId, method }) => {
    await trx.deleteFrom("core_two_factor").where("id", "=", id).execute();
    await trx.updateTable("core_user").set({ twoFactorEnabled: false, updatedAt: now }).where("id", "=", userId).execute();
    await deletePendingChallenges(trx, userId);
    await recordEvent(trx, { userId, kind: "twoFactor.disabled", ip: options.clientIp, detail: { method }, now });
    return { disabled: true as const };
  });
}

/** Sustituye TODOS los códigos de recuperación (`contract.core.twoFactor.regenerateRecoveryCodes`). */
export async function regenerateRecoveryCodes(actor: Actor, input: TwoFactorProofInput, options: TwoFactorOptions): Promise<RecoveryCodesOutput> {
  const { now } = options;
  return withProof(actor, input, options, async (trx, { id, userId, method }) => {
    const recovery = options.crypto.newRecoveryCodes(userId);
    await trx.updateTable("core_two_factor").set({ backupCodes: recovery.stored, updatedAt: now }).where("id", "=", id).execute();
    await recordEvent(trx, { userId, kind: "twoFactor.recoveryCodesRegenerated", ip: options.clientIp, detail: { method }, now });
    return { recoveryCodes: recovery.codes };
  });
}

/**
 * Quita el segundo factor de una cuenta sin pedir nada, en la transacción de quien llama, y cierra
 * TODAS sus sesiones web. `wasEnabled: false` si no lo tenía, y entonces no cierra ni anota nada.
 * Bloquea la fila del segundo factor antes que la de la cuenta, como confirmarlo o quitarlo.
 */
export async function removeTwoFactor(trx: Trx, userId: string, options: { by: "cli" | "admin"; ip: string | null; now: Date }): Promise<{ wasEnabled: boolean; closedSessions: number }> {
  const { now } = options;
  const removed = await trx.deleteFrom("core_two_factor").where("userId", "=", userId).returning("verified").executeTakeFirst();
  const user = await lockUser(trx, userId);
  // Cualquiera de las dos marcas cuenta: si discreparan, esto es lo que lo arregla.
  if (!user?.twoFactorEnabled && !removed?.verified) return { wasEnabled: false, closedSessions: 0 };
  await trx.updateTable("core_user").set({ twoFactorEnabled: false, updatedAt: now }).where("id", "=", userId).execute();
  const closed = await trx.deleteFrom("core_session").where("userId", "=", userId).returning("id").execute();
  await deletePendingChallenges(trx, userId);
  await recordEvent(trx, { userId, kind: "twoFactor.disabled", ip: options.ip, detail: { by: options.by }, now });
  return { wasEnabled: true, closedSessions: closed.length };
}

/**
 * `fogarr user disable-2fa`: la salida de quien ha perdido el teléfono Y los códigos. Desde la web
 * lo hace un administrador (`@/core/admin`). `null` si no existe la cuenta.
 */
export async function disableTwoFactorByEmail(email: string, options: { now: Date }): Promise<{ wasEnabled: boolean; closedSessions: number } | null> {
  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      const user = await trx.selectFrom("core_user").select("id").where("email", "=", email.trim().toLowerCase()).where("isGuest", "=", false).executeTakeFirst();
      return user ? removeTwoFactor(trx, user.id, { by: "cli", ip: null, now: options.now }) : null;
    });
}
