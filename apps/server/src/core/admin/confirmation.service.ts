import type { Kysely, Transaction } from "kysely";
import type { AdminConfirmationInput, AdminConfirmationOutput } from "@fogarr/core/contract";
import { ADMIN_CONFIRMATION_TTL_MS, DeniedError, RateLimitedError, type AdminConfirmationMethod } from "@fogarr/core/kernel";
import { instantFromDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { recordAdminEvent, requireInstanceAdmin } from "@/core/instance";
import { ADMIN_CONFIRMATION_RULE, consumeRateLimit } from "@/core/rate-limit";
import { lockUser } from "@/core/users";
import type { ConfirmableCall } from "./config";
import { adminTransaction } from "./users-write";

// Contraseña antes de las acciones delicadas (docs/spec/01-nucleo.md, RF-NUC-18). La confirmación es
// de UNA sesión (`core_session.adminConfirmedAt`) y dura `ADMIN_CONFIRMATION_TTL_MS`. Una cuenta sin
// contraseña (solo SSO) confirma volviendo a entrar: la marca la pone el inicio de sesión
// (`@/core/auth`, `beforeSessionCreate`), nunca esta ruta.

const incorrect = () => new DeniedError("PASSWORD_INCORRECT", "La contraseña no es correcta");

async function passwordHashOf(userId: string, db: Kysely<DB>): Promise<string | null> {
  const account = await db.selectFrom("core_account").select("password").where("userId", "=", userId).where("providerId", "=", "credential").executeTakeFirst();
  return account?.password ?? null;
}

async function confirmationRequired(userId: string, db: Kysely<DB>): Promise<DeniedError> {
  const method: AdminConfirmationMethod = (await passwordHashOf(userId, db)) === null ? "signIn" : "password";
  return new DeniedError("CONFIRMATION_REQUIRED", "Hay que confirmar quién eres", { method });
}

async function assertConfirmed(call: ConfirmableCall, userId: string, db: Kysely<DB>): Promise<void> {
  const oldest = new Date(call.now.getTime() - ADMIN_CONFIRMATION_TTL_MS);
  // Una marca del futuro (el reloj ha retrocedido) no vale más de lo que tardan en desfasarse dos réplicas.
  const newest = new Date(call.now.getTime() + 60_000);
  const session =
    call.sessionId === null
      ? undefined
      : await db.selectFrom("core_session").select("id").where("id", "=", call.sessionId).where("userId", "=", userId).where("adminConfirmedAt", ">", oldest).where("adminConfirmedAt", "<", newest).executeTakeFirst();
  if (!session) throw await confirmationRequired(userId, db);
}

/**
 * Primera línea de las acciones delicadas, en lugar de `requireInstanceAdmin`: además, 403
 * `CONFIRMATION_REQUIRED` (`data.method`) sin una confirmación reciente en ESTA sesión. Va antes de
 * gastar ningún límite y sin mirar si la cuenta afectada existe. Devuelve su `userId`.
 */
export async function requireConfirmedAdmin(call: ConfirmableCall): Promise<string> {
  const userId = await requireInstanceAdmin(call.actor);
  await assertConfirmed(call, userId, getRootDb());
  return userId;
}

/** `adminTransaction` de una acción delicada: ya dentro, vuelve a comprobar también la confirmación. */
export function confirmedTransaction<T>(call: ConfirmableCall, byUserId: string, change: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
  return adminTransaction(byUserId, async (trx) => {
    await assertConfirmed(call, byUserId, trx);
    return change(trx);
  });
}

/**
 * Confirma con la contraseña. Cada intento, acierte o no, cuenta para un límite por USUARIO, como al
 * cambiarla; los fallidos quedan en el historial de seguridad.
 */
export async function confirmAdmin(
  call: ConfirmableCall,
  input: AdminConfirmationInput,
  /** El verificador del inicio de sesión: scrypt, o bcrypt heredado de killbill. */
  verifyPassword: (hash: string, password: string) => Promise<boolean>,
): Promise<AdminConfirmationOutput> {
  const { now, sessionId } = call;
  const userId = await requireInstanceAdmin(call.actor);
  const root = getRootDb();
  const verdict = await consumeRateLimit(`admin-confirmation:${userId}`, ADMIN_CONFIRMATION_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
  const hash = await passwordHashOf(userId, root);
  if (hash === null || sessionId === null) throw await confirmationRequired(userId, root);
  if (!(await verifyPassword(hash, input.password))) {
    await recordAdminEvent(root, { kind: "admin.confirmationFailed", userId, byUserId: userId, ip: call.clientIp, now });
    throw incorrect();
  }
  await adminTransaction(userId, async (trx) => {
    // El mismo bloqueo que toma quien cambia la contraseña: si ha cambiado mientras se comprobaba, la
    // anterior no confirma nada. El hash también cambia al re-hashear una heredada: se vuelve a mirar.
    await lockUser(trx, userId);
    const current = await passwordHashOf(userId, trx);
    if (current === null || (current !== hash && !(await verifyPassword(current, input.password)))) throw incorrect();
    const updated = await trx.updateTable("core_session").set({ adminConfirmedAt: now }).where("id", "=", sessionId).where("userId", "=", userId).returning("id").executeTakeFirst();
    if (!updated) throw await confirmationRequired(userId, trx);
  });
  return { confirmedUntil: instantFromDb(new Date(now.getTime() + ADMIN_CONFIRMATION_TTL_MS)) };
}
