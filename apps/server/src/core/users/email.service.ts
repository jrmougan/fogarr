import { createHash } from "node:crypto";
import type { Transaction } from "kysely";
import type { EmailChangeInput, EmailConfirmInput, EmailConfirmOutput, EmailLinkRequestOutput } from "@fogarr/core/contract";
import { DeniedError, FeatureDisabledError, ForbiddenError, PolicyError, RateLimitedError, UnauthorizedError, type SecurityEventKind } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { confirmIdentity, requireWebActor, type IdentityCall } from "@/core/identity";
import { logger } from "@/core/kernel";
import { isMailActive, mailSettings } from "@/core/mail";
import { notifyFrom } from "@/core/notifications";
import { consumeRateLimit, EMAIL_ADDRESS_RULE, EMAIL_CONFIRM_RULE, EMAIL_LINK_RULE, type RateLimitRule } from "@/core/rate-limit";
import { cancelEmailLinks, EMAIL_CHANGE_TTL_MS, EMAIL_NOTICE_TTL_MS, EMAIL_VERIFY_TTL_MS, lookupEmailTokenHash } from "./email-links";
import { ACCOUNT_EMAIL_JOB } from "./email-mail.service";
import { lockUser } from "./lock-user";
import { deletePasswordResets } from "./password-reset.service";

// Verificar y cambiar el correo de MI cuenta (docs/spec/01-nucleo.md, RF-NUC-176 y RF-NUC-177). Aquí
// no se envía nada: se deja una fila en `core_account_email` y la manda `./email-mail.service`.
//
// Orden de bloqueo: la cuenta y después el resto. Ninguna dirección va al historial ni al registro.

const UNIQUE_VIOLATION = "23505";
const EMAIL_INDEX = "core_user_email_key";

type Trx = Transaction<DB>;

const invalidLink = () => new DeniedError("EMAIL_LINK_INVALID", "El enlace no es válido o ha caducado");

async function limit(key: string, rule: RateLimitRule, now: Date): Promise<void> {
  const verdict = await consumeRateLimit(key, rule, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
}

function requireMail(): void {
  if (!isMailActive()) throw new FeatureDisabledError("Esta instancia no envía correo");
}

/** La cuenta, bloqueada, y la sesión que hace la petición, todavía viva. */
async function lockAccount(trx: Trx, call: IdentityCall, userId: string) {
  const user = await lockUser(trx, userId);
  const session =
    call.sessionId === null
      ? undefined
      : await trx.selectFrom("core_session").select("id").where("id", "=", call.sessionId).where("userId", "=", userId).where("expiresAt", ">", call.now).executeTakeFirst();
  if (!user || !session) throw new UnauthorizedError("La sesión ya no vale");
  const { email, emailVerified } = await trx.selectFrom("core_user").select(["email", "emailVerified"]).where("id", "=", userId).executeTakeFirstOrThrow();
  return { ...user, email, emailVerified };
}

/** Lo mismo, para quien pide un enlace. */
async function lockRequester(trx: Trx, call: IdentityCall, userId: string) {
  const user = await lockAccount(trx, call, userId);
  if (user.disabledAt !== null) throw new UnauthorizedError("La cuenta está desactivada");
  if (user.isGuest) throw new ForbiddenError("Una cuenta de invitado no tiene correo");
  return user;
}

async function insertMail(trx: Trx, mail: { userId: string; kind: "VERIFY" | "CHANGE" | "NOTICE_REQUESTED" | "NOTICE_CHANGED"; address: string; ttlMs: number; now: Date; silent?: boolean }): Promise<void> {
  const { userId, kind, address, now } = mail;
  await trx
    .insertInto("core_account_email")
    .values({ id: createId(), userId, kind, address, expiresAt: new Date(now.getTime() + mail.ttlMs), nextAttemptAt: mail.silent ? null : now, createdAt: now, updatedAt: now })
    .execute();
}

async function record(trx: Trx, kind: SecurityEventKind, userId: string, call: IdentityCall): Promise<void> {
  await trx.insertInto("core_security_event").values({ id: createId(), userId, kind, ip: call.clientIp, createdAt: call.now }).execute();
}

/** Un empujón: si la cola no está en marcha, el trabajo pasa cada minuto. */
async function wakeMailer(): Promise<void> {
  await mailSettings()
    .enqueue(ACCOUNT_EMAIL_JOB, {})
    .catch((err: unknown) => logger.warn({ err }, "no se ha podido adelantar el envío de un correo de la cuenta"));
}

/**
 * Pide un enlace que verifica el correo que ya tiene la cuenta (`contract.core.me.sendEmailVerification`,
 * RF-NUC-176). Uno nuevo anula el anterior. Sin correo, o ya verificado, no hay nada que enviar: se acepta
 * igual.
 */
export async function sendEmailVerification(call: IdentityCall): Promise<EmailLinkRequestOutput> {
  const userId = requireWebActor(call.actor);
  const { now } = call;
  requireMail();
  await limit(`email-link:${userId}`, EMAIL_LINK_RULE, now);

  const requested = await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const { email, emailVerified } = await lockRequester(trx, call, userId);
      if (email === null || emailVerified) return false;
      await trx.deleteFrom("core_account_email").where("userId", "=", userId).where("kind", "=", "VERIFY").execute();
      await insertMail(trx, { userId, kind: "VERIFY", address: email, ttlMs: EMAIL_VERIFY_TTL_MS, now });
      await record(trx, "email.verificationRequested", userId, call);
      return true;
    });
  if (requested) await wakeMailer();
  return { accepted: true };
}

/**
 * Pide cambiar el correo (`contract.core.me.changeEmail`, RF-NUC-177). No cambia hasta abrir el enlace que
 * llega al nuevo; al de ahora se le avisa.
 *
 * NUNCA se mira si la dirección es de otra cuenta. Si esa dirección ya ha recibido demasiados mensajes, el
 * enlace no se envía, pero todo lo demás es idéntico (el cambio figura pendiente, sustituye al anterior y se
 * avisa): quien lo pide no puede notarlo.
 *
 * Primero la identidad, que tiene su propio tope: una contraseña mala no gasta los enlaces del dueño.
 */
export async function changeEmail(call: IdentityCall, input: EmailChangeInput): Promise<EmailLinkRequestOutput> {
  requireWebActor(call.actor);
  const { now } = call;
  requireMail();
  const identity = await confirmIdentity(call, input.password);
  const { userId } = identity;
  await limit(`email-link:${userId}`, EMAIL_LINK_RULE, now);
  const address = input.email.trim().toLowerCase();
  const addressKey = createHash("sha256").update(address, "utf8").digest("hex");
  const { allowed } = await consumeRateLimit(`email-address:${addressKey}`, EMAIL_ADDRESS_RULE, now);

  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const { email: current } = await lockRequester(trx, call, userId);
      await identity.recheck(trx);
      if (address === current) throw new PolicyError("EMAIL_UNCHANGED", "Ese ya es el correo de tu cuenta");
      await trx.deleteFrom("core_account_email").where("userId", "=", userId).where("kind", "=", "CHANGE").execute();
      await insertMail(trx, { userId, kind: "CHANGE", address, ttlMs: EMAIL_CHANGE_TTL_MS, now, silent: !allowed });
      if (current !== null) await insertMail(trx, { userId, kind: "NOTICE_REQUESTED", address: current, ttlMs: EMAIL_NOTICE_TTL_MS, now });
      await record(trx, "email.changeRequested", userId, call);
    });
  await wakeMailer();
  return { accepted: true };
}

/** Deja un aviso en el hogar `PERSONAL`, donde no hay nadie más. Por correo ya va el suyo a la dirección anterior. */
async function notifyEmailChanged(trx: Trx, userId: string, now: Date): Promise<void> {
  const personal = await trx
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .select(["m.id as memberId", "m.householdId"])
    .where("m.userId", "=", userId)
    .where("m.status", "=", "ACTIVE")
    .where("h.type", "=", "PERSONAL")
    .executeTakeFirst();
  if (!personal) {
    logger.warn({ userId }, "la cuenta no tiene hogar personal donde avisar de un cambio de correo");
    return;
  }
  await notifyFrom(
    { householdId: personal.householdId, db: tenantDb(trx, personal.householdId), actorMemberId: null, now, rootDb: trx },
    {
      type: "core.account.emailChanged",
      recipients: [personal.memberId],
      titleKey: "core.notifications.emailChanged.title",
      bodyKey: "core.notifications.emailChanged.body",
      params: {},
      email: false,
      ref: { moduleId: "core", entityType: "account", entityId: "security" },
    },
  );
}

/**
 * Usa un enlace (`contract.core.me.confirmEmail`, RF-NUC-176 y RF-NUC-177). Solo vale con la sesión de SU
 * cuenta y una vez (`DELETE … RETURNING`). Todo lo que no sirve responde lo mismo, también que la dirección
 * sea ya de otra cuenta: el error deshace la transacción y el enlace de otro no se gasta.
 *
 * Cambiar el correo no cierra sesiones, pero anula los enlaces de contraseña y de correo pendientes.
 */
export async function confirmEmail(call: IdentityCall, input: EmailConfirmInput): Promise<EmailConfirmOutput> {
  const userId = requireWebActor(call.actor);
  const { now } = call;
  await limit(`email-confirm:${userId}`, EMAIL_CONFIRM_RULE, now);
  const tokenHash = lookupEmailTokenHash(input.token);
  if (tokenHash === null) throw invalidLink();

  try {
    return await getRootDb()
      .transaction()
      .execute(async (trx) => {
        const user = await lockAccount(trx, call, userId);
        if (user.isGuest || user.disabledAt !== null) throw invalidLink();
        const link = await trx
          .deleteFrom("core_account_email")
          .where("tokenHash", "=", tokenHash)
          .where("userId", "=", userId)
          .returning(["kind", "address", "expiresAt"])
          .executeTakeFirst();
        if (!link || link.expiresAt.getTime() <= now.getTime()) throw invalidLink();

        if (link.kind === "VERIFY") {
          if (link.address !== user.email) throw invalidLink();
          await trx.updateTable("core_user").set({ emailVerified: true, updatedAt: now }).where("id", "=", userId).execute();
          await record(trx, "email.verified", userId, call);
          return { email: link.address, changed: false };
        }

        await trx.updateTable("core_user").set({ email: link.address, emailVerified: true, updatedAt: now }).where("id", "=", userId).execute();
        await cancelEmailLinks(trx, userId);
        await deletePasswordResets(trx, userId);
        // Uno de «lo han pedido» que aún no ha salido diría que todavía no ha cambiado.
        await trx.deleteFrom("core_account_email").where("userId", "=", userId).where("kind", "=", "NOTICE_REQUESTED").execute();
        if (user.email !== null) await insertMail(trx, { userId, kind: "NOTICE_CHANGED", address: user.email, ttlMs: EMAIL_NOTICE_TTL_MS, now });
        await notifyEmailChanged(trx, userId, now);
        await record(trx, "email.changed", userId, call);
        return { email: link.address, changed: true };
      })
      .then(async (result) => {
        if (result.changed) await wakeMailer();
        return result;
      });
  } catch (error) {
    const { code, constraint } = error as { code?: unknown; constraint?: unknown };
    if (code === UNIQUE_VIOLATION && constraint === EMAIL_INDEX) throw invalidLink();
    throw error;
  }
}
