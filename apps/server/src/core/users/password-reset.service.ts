import type { PasswordResetCompleteInput, PasswordResetCompleteOutput } from "@fogarr/core/contract";
import type { Kysely, Transaction } from "kysely";
import { DeniedError, RateLimitedError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { revokeUserApiKeys } from "@/core/api-keys";
import { revokeUserDevices } from "@/core/devices";
import { clientKey, consumeRateLimit, PASSWORD_RESET_RULE } from "@/core/rate-limit";
import { deletePendingChallenges } from "./two-factor.service";
import { lockUser } from "./lock-user";
import { generateResetToken, lookupResetIdentifier, RESET_IDENTIFIER_LIKE, resetIdentifierOf } from "./reset-token";

/** Un enlace de restablecimiento caduca en 1 hora (RF-NUC-13). */
export const PASSWORD_RESET_TTL_MS = 60 * 60_000;
/** Ruta de la web que canjea el enlace. El token va en el FRAGMENTO: no llega al servidor al abrirla. */
export const PASSWORD_RESET_PATH = "/reset-password";

export interface CreatedPasswordReset {
  /** El token en claro: se entrega UNA vez y no se guarda ni se registra. */
  token: string;
  expiresAt: Date;
  /** La cuenta tiene segundo factor: el enlace no lo quita y se seguirá pidiendo al entrar. */
  twoFactorEnabled: boolean;
  /** La cuenta está desactivada: el enlace no valdrá mientras lo siga estando. */
  disabled: boolean;
}

/** Enlace completo para un token: `<FOGARR_URL>/reset-password#token=<token>`. */
export function passwordResetLink(publicUrl: string, token: string): string {
  return `${publicUrl.replace(/\/+$/, "")}${PASSWORD_RESET_PATH}#token=${token}`;
}

/** Anula los enlaces de restablecimiento sin usar de una cuenta. */
export async function deletePasswordResets(trx: Transaction<DB>, userId: string): Promise<void> {
  await trx.deleteFrom("core_verification").where("value", "=", userId).where("identifier", "like", RESET_IDENTIFIER_LIKE).execute();
}

/** Anula los enlaces de una cuenta creados antes de ese instante. */
export async function deleteOlderPasswordResets(trx: Transaction<DB>, userId: string, before: Date): Promise<void> {
  await trx.deleteFrom("core_verification").where("value", "=", userId).where("identifier", "like", RESET_IDENTIFIER_LIKE).where("createdAt", "<", before).execute();
}

/** Anula UN enlace. */
export async function deletePasswordReset(db: Kysely<DB>, token: string): Promise<void> {
  await db.deleteFrom("core_verification").where("identifier", "=", resetIdentifierOf(token)).execute();
}

/**
 * Crea un enlace de un solo uso para fijar la contraseña de una cuenta, en la transacción de quien
 * llama, que ya la tiene bloqueada (`lockUser`) y ha comprobado que puede tenerlo.
 *
 * Se guarda el sha256 del token, nunca el token. Un enlace nuevo anula los anteriores del
 * mismo usuario: solo vale el último. Con `keepOthers` no: los anula quien llama cuando el nuevo ha
 * salido de verdad (`deleteOlderPasswordResets`).
 */
export async function issuePasswordReset(trx: Transaction<DB>, userId: string, options: { now: Date; ttlMs: number; keepOthers?: boolean }): Promise<{ token: string; expiresAt: Date }> {
  const { now } = options;
  const token = generateResetToken();
  const expiresAt = new Date(now.getTime() + options.ttlMs);
  if (!options.keepOthers) await deletePasswordResets(trx, userId);
  await trx
    .insertInto("core_verification")
    .values({ id: createId(), identifier: resetIdentifierOf(token), value: userId, expiresAt, createdAt: now, updatedAt: now })
    .execute();
  return { token, expiresAt };
}

/**
 * Crea un enlace de restablecimiento para la cuenta de ese correo, o `null` si no existe. Lo llama
 * SOLO quien ya tiene acceso al servidor (`fogarr user reset-password`); desde la web lo genera un
 * administrador (`@/core/admin`) y, por correo, `./password-reset-request.service`.
 */
export async function createPasswordReset(email: string, options: { now: Date }): Promise<CreatedPasswordReset | null> {
  const normalized = email.trim().toLowerCase();
  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      const user = await trx.selectFrom("core_user").select(["id", "twoFactorEnabled", "disabledAt"]).where("email", "=", normalized).where("isGuest", "=", false).forNoKeyUpdate().executeTakeFirst();
      if (!user) return null;
      const link = await issuePasswordReset(trx, user.id, { now: options.now, ttlMs: PASSWORD_RESET_TTL_MS });
      return { ...link, twoFactorEnabled: user.twoFactorEnabled, disabled: user.disabledAt !== null };
    });
}

export interface CompletePasswordResetOptions {
  hashPassword(password: string): Promise<string>;
  clientIp: string | null;
  now: Date;
}

const invalidLink = () => new DeniedError("RESET_LINK_INVALID", "El enlace no es válido o ha caducado");

/**
 * Fija una contraseña nueva con un enlace de restablecimiento
 * (`contract.core.passwordReset.complete`, RF-NUC-13).
 *
 *  - Un solo uso: la fila del enlace se BORRA en la misma transacción que fija la
 *    contraseña (`DELETE … RETURNING`); de dos canjes simultáneos, el segundo espera y ya
 *    no la encuentra.
 *  - Un enlace desconocido, mal formado, ya usado o caducado responde lo mismo
 *    (403 `RESET_LINK_INVALID`), tras calcular igualmente el hash de la contraseña.
 *  - Cierra TODAS las sesiones del usuario, desvincula TODOS sus dispositivos y revoca
 *    TODAS sus claves de API (`PASSWORD_RESET`) y anula sus demás enlaces. No abre sesión.
 *  - Queda en el historial de seguridad (`password.reset`, RF-NUC-156).
 *  - Borra los inicios de sesión a medias, pero NO desactiva el segundo factor (RF-NUC-15).
 *  - Con la cuenta desactivada ningún enlace vale (RF-NUC-18), y desactivarla los anula.
 */
export async function completePasswordReset(input: PasswordResetCompleteInput, options: CompletePasswordResetOptions): Promise<PasswordResetCompleteOutput> {
  const { now } = options;
  const verdict = await consumeRateLimit(`password-reset:${clientKey(options.clientIp)}`, PASSWORD_RESET_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });

  const identifier = lookupResetIdentifier(input.token);
  const passwordHash = await options.hashPassword(input.password);
  if (!identifier) throw invalidLink();

  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      // La cuenta se bloquea ANTES de gastar el enlace, el orden de quien la desactiva: al revés se
      // bloquearían entre sí.
      const pending = await trx.selectFrom("core_verification").select("value").where("identifier", "=", identifier).executeTakeFirst();
      const user = pending && (await lockUser(trx, pending.value));
      if (!user || user.isGuest || user.disabledAt !== null) throw invalidLink();
      const userId = user.id;
      const link = await trx.deleteFrom("core_verification").where("identifier", "=", identifier).returning("expiresAt").executeTakeFirst();
      // Caducado: el error deshace la transacción y la fila queda como estaba (igual de inútil).
      if (!link || link.expiresAt.getTime() <= now.getTime()) throw invalidLink();
      const updated = await trx
        .updateTable("core_account")
        .set({ password: passwordHash, updatedAt: now })
        .where("userId", "=", userId)
        .where("providerId", "=", "credential")
        .returning("id")
        .execute();
      if (updated.length === 0) {
        // Cuenta sin contraseña todavía: nace la credencial con la forma de Better Auth.
        await trx
          .insertInto("core_account")
          .values({ id: createId(), userId, accountId: userId, providerId: "credential", password: passwordHash, createdAt: now, updatedAt: now })
          .execute();
      }
      await trx.insertInto("core_security_event").values({ id: createId(), userId, kind: "password.reset", ip: options.clientIp, createdAt: now }).execute();
      await trx.deleteFrom("core_session").where("userId", "=", userId).execute();
      await deletePendingChallenges(trx, userId);
      await revokeUserDevices(trx, userId, { reason: "PASSWORD_RESET", now, ip: options.clientIp });
      await revokeUserApiKeys(trx, userId, { reason: "PASSWORD_RESET", now, ip: options.clientIp });
      await deletePasswordResets(trx, userId);
    });
  return { reset: true };
}
