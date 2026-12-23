import type { Kysely, Transaction } from "kysely";
import { DeniedError, ForbiddenError, RateLimitedError, RECENT_SIGN_IN_MS, UnauthorizedError, type IdentityConfirmationMethod } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { isWebSession, type Actor } from "@/core/kernel";
import { consumeRateLimit, IDENTITY_CONFIRMATION_RULE } from "@/core/rate-limit";

// Demostrar quién eres antes de lo que no se deshace: borrar la cuenta (RF-NUC-17) o un hogar
// (RF-NUC-28). A diferencia de `/admin` (`adminConfirmedAt`, 10 minutos), aquí NO queda nada
// abierto: la contraseña va en la propia petición y vale solo para ella.

export interface IdentityCall {
  actor: Actor;
  /** `core_session.id` de la petición; `null` si no llega por una sesión web viva. */
  sessionId: string | null;
  clientIp: string | null;
  now: Date;
  /** El verificador del inicio de sesión: scrypt, o bcrypt heredado de killbill. */
  verifyPassword(hash: string, password: string): Promise<boolean>;
}

export interface ConfirmedIdentity {
  userId: string;
  /**
   * Lo repite DENTRO de la transacción, con la cuenta ya bloqueada por quien llama (`FOR UPDATE`): si
   * la contraseña ha cambiado, la sesión se ha cerrado o la cuenta se ha desactivado mientras se
   * comprobaba, lanza y no se borra nada.
   */
  recheck(trx: Transaction<DB>): Promise<void>;
}

const incorrect = () => new DeniedError("PASSWORD_INCORRECT", "La contraseña no es correcta");

const confirmationRequired = (method: IdentityConfirmationMethod) => new DeniedError("CONFIRMATION_REQUIRED", "Hay que confirmar quién eres", { method });

async function passwordHashOf(userId: string, db: Kysely<DB>): Promise<string | null> {
  const account = await db.selectFrom("core_account").select("password").where("userId", "=", userId).where("providerId", "=", "credential").executeTakeFirst();
  return account?.password ?? null;
}

async function sessionOf(call: IdentityCall, userId: string, db: Kysely<DB>) {
  if (call.sessionId === null) return undefined;
  return db.selectFrom("core_session").select("createdAt").where("id", "=", call.sessionId).where("userId", "=", userId).where("expiresAt", ">", call.now).executeTakeFirst();
}

const isRecent = (createdAt: Date, now: Date) => {
  const age = now.getTime() - createdAt.getTime();
  // Una sesión «del futuro» no vale más de lo que tardan en desfasarse dos relojes.
  return age < RECENT_SIGN_IN_MS && age > -60_000;
};

/** Solo sesión web: ni un dispositivo ni una clave de API. */
export function requireWebActor(actor: Actor): string {
  if (!isWebSession(actor)) throw new ForbiddenError("Hace falta una sesión web");
  return actor.userId;
}

/** Cómo tiene que confirmar esta cuenta y si, volviendo a entrar, ya lo ha hecho. */
export async function identityMethod(call: Pick<IdentityCall, "actor" | "sessionId" | "now">): Promise<{ method: IdentityConfirmationMethod; recentlySignedIn: boolean }> {
  const userId = requireWebActor(call.actor);
  const root = getRootDb();
  if ((await passwordHashOf(userId, root)) !== null) return { method: "password", recentlySignedIn: false };
  const session = await sessionOf(call as IdentityCall, userId, root);
  return { method: "signIn", recentlySignedIn: session !== undefined && isRecent(session.createdAt, call.now) };
}

/**
 * Comprueba la contraseña o, en una cuenta que no tiene, que la sesión es de hace menos de 10
 * minutos. Cada intento con contraseña, acierte o no, cuenta para un límite por USUARIO, y los
 * fallidos quedan en el historial de seguridad.
 */
export async function confirmIdentity(call: IdentityCall, password: string | undefined): Promise<ConfirmedIdentity> {
  const userId = requireWebActor(call.actor);
  const { now } = call;
  const root = getRootDb();
  if (!(await sessionOf(call, userId, root))) throw new UnauthorizedError("La sesión ya no vale");
  const hash = await passwordHashOf(userId, root);

  const recheckAccount = async (trx: Transaction<DB>) => {
    const user = await trx.selectFrom("core_user").select("disabledAt").where("id", "=", userId).executeTakeFirst();
    const session = await sessionOf(call, userId, trx);
    if (!user || user.disabledAt !== null || !session) throw new UnauthorizedError("La sesión ya no vale");
    return session;
  };

  if (hash === null) {
    const assertRecent = async (session: { createdAt: Date } | undefined) => {
      if (!session || !isRecent(session.createdAt, now)) throw confirmationRequired("signIn");
    };
    await assertRecent(await sessionOf(call, userId, root));
    return {
      userId,
      recheck: async (trx) => {
        const session = await recheckAccount(trx);
        // Le han puesto contraseña mientras tanto: ahora hay que escribirla.
        if ((await passwordHashOf(userId, trx)) !== null) throw confirmationRequired("password");
        await assertRecent(session);
      },
    };
  }

  if (password === undefined) throw confirmationRequired("password");
  const verdict = await consumeRateLimit(`identity-confirmation:${userId}`, IDENTITY_CONFIRMATION_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
  if (!(await call.verifyPassword(hash, password))) {
    await root
      .insertInto("core_security_event")
      .values({ id: createId(), userId, kind: "identity.confirmationFailed", ip: call.clientIp, createdAt: now })
      .execute();
    throw incorrect();
  }
  return {
    userId,
    recheck: async (trx) => {
      await recheckAccount(trx);
      const current = await passwordHashOf(userId, trx);
      // El hash también cambia al re-hashear uno heredado de killbill: por eso se vuelve a verificar.
      if (current === null || (current !== hash && !(await call.verifyPassword(current, password)))) throw incorrect();
    },
  };
}
