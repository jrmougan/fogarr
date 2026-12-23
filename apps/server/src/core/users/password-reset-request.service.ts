import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import type { PasswordResetRequestInput, PasswordResetRequestOutput } from "@fogarr/core/contract";
import { FeatureDisabledError, RateLimitedError } from "@fogarr/core/kernel";
import { SSO_PROVIDER_ID } from "@/core/auth";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { defineJob } from "@/core/jobs";
import { logger } from "@/core/kernel";
import { isMailActive, MailError, mailSettings, mailTranslator, sendMail } from "@/core/mail";
import { clientKey, consumeRateLimit, PASSWORD_RESET_ACCOUNT_RULE, PASSWORD_RESET_REQUEST_RULE } from "@/core/rate-limit";
import { lockUser } from "./lock-user";
import { deletePasswordReset, issuePasswordReset, PASSWORD_RESET_TTL_MS, passwordResetLink } from "./password-reset.service";

// «He olvidado la contraseña» (docs/spec/01-nucleo.md, RF-NUC-13). La petición responde sin haber
// mirado si la cuenta existe. El enlace se crea al ENVIARLO, en el trabajo: su token no se guarda, no
// viaja en la cola ni se registra.

export const PASSWORD_RESET_MAIL_JOB = "core.mail.passwordReset";
/** Pasado este tiempo quien lo pidió ya no lo espera. */
const REQUEST_MAX_AGE_MS = 60 * 60_000;
/** Peticiones en segundo plano a la vez. Van de una en una; las que pasen de aquí se descartan. */
const MAX_PENDING = 100;

let queue: Promise<void> = Promise.resolve();
let pending = 0;

async function handleRequest(email: string, now: Date): Promise<void> {
  // El límite por cuenta cuenta igual exista o no, y quien lo supera no lo nota.
  const key = createHash("sha256").update(email, "utf8").digest("hex");
  if (!(await consumeRateLimit(`password-reset-account:${key}`, PASSWORD_RESET_ACCOUNT_RULE, now)).allowed) return;
  const user = await getRootDb().selectFrom("core_user").select("id").where("email", "=", email).executeTakeFirst();
  if (!user) return;
  const jobId = await mailSettings().enqueue(PASSWORD_RESET_MAIL_JOB, { userId: user.id, requestedAt: now.toISOString() });
  if (jobId === null) logger.warn({}, "enlace de contraseña sin enviar: la cola de trabajos no está en marcha");
}

/** `contract.core.passwordReset.request`: la respuesta es la misma, y tarda lo mismo, haya o no cuenta. */
export async function requestPasswordReset(input: PasswordResetRequestInput, options: { clientIp: string | null; now: Date }): Promise<PasswordResetRequestOutput> {
  if (!isMailActive()) throw new FeatureDisabledError("Esta instancia no envía correo");
  const { now } = options;
  const verdict = await consumeRateLimit(`password-reset-request:${clientKey(options.clientIp)}`, PASSWORD_RESET_REQUEST_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });

  if (pending >= MAX_PENDING) {
    logger.warn({ pending }, "demasiadas peticiones de enlace de contraseña a la vez: se descarta una");
    return { accepted: true };
  }
  pending += 1;
  const email = input.email.trim().toLowerCase();
  queue = queue
    .then(() => handleRequest(email, now))
    .catch((err: unknown) => logger.error({ err }, "no se ha podido atender una petición de enlace de contraseña"))
    .finally(() => {
      pending -= 1;
    });
  return { accepted: true };
}

/** Espera a lo que quede en segundo plano: la parada del proceso y las pruebas. */
export async function settlePasswordResetRequests(): Promise<void> {
  await queue;
}

/** Entra solo por SSO: no se le crea una contraseña por correo. Una cuenta sin nada todavía (la crea un administrador) no lo es. */
async function isSsoOnly(db: Kysely<DB>, userId: string): Promise<boolean> {
  const accounts = await db.selectFrom("core_account").select("providerId").select((eb) => eb("password", "is not", null).as("hasPassword")).where("userId", "=", userId).execute();
  return accounts.some((account) => account.providerId === SSO_PROVIDER_ID) && !accounts.some((account) => account.hasPassword);
}

function parsePayload(payload: unknown): { userId: string; requestedAt: number } | null {
  const { userId, requestedAt } = (payload ?? {}) as { userId?: unknown; requestedAt?: unknown };
  const at = typeof requestedAt === "string" ? Date.parse(requestedAt) : Number.NaN;
  return typeof userId === "string" && !Number.isNaN(at) ? { userId, requestedAt: at } : null;
}

async function sendPasswordReset(payload: unknown, run: { now: Date; signal: AbortSignal }): Promise<void> {
  const request = parsePayload(payload);
  if (!request || !isMailActive() || run.now.getTime() - request.requestedAt > REQUEST_MAX_AGE_MS) return;
  const { userId } = request;
  const root = getRootDb();

  const issued = await root.transaction().execute(async (trx) => {
    const user = await lockUser(trx, userId);
    if (!user || user.isGuest || user.disabledAt !== null || (await isSsoOnly(trx, userId))) return null;
    const { email, locale } = await trx.selectFrom("core_user").select(["email", "locale"]).where("id", "=", userId).executeTakeFirstOrThrow();
    if (!email) return null;
    // No anula los que hubiera: esto lo pide cualquiera que sepa el correo, y uno puede ser el que ha
    // dado un administrador. Al usar uno dejan de valer todos.
    const link = await issuePasswordReset(trx, userId, { now: run.now, ttlMs: PASSWORD_RESET_TTL_MS, keepOthers: true });
    return { email, locale, token: link.token };
  });
  if (!issued) return;

  const { publicUrl, instanceName: instance } = mailSettings();
  const { locale, t } = mailTranslator(issued.locale);
  const text = (key: string) => t(`core.mail.passwordReset.${key}`, { instance });
  try {
    await sendMail({
      to: issued.email,
      locale,
      signal: run.signal,
      content: {
        subject: text("subject"),
        title: text("title"),
        paragraphs: [text("body"), text("expires")],
        action: { label: text("action"), url: passwordResetLink(publicUrl, issued.token) },
        footer: [text("footer")],
      },
    });
  } catch (error) {
    // Puede haber llegado: ni se anula ni se manda otro. Caduca solo.
    if (error instanceof MailError && error.uncertain) return;
    // Un enlace que no ha llegado a nadie no se queda vivo: el reintento crea otro.
    await deletePasswordReset(root, issued.token).catch((err: unknown) => logger.error({ err }, "no se ha podido anular un enlace de contraseña sin enviar"));
    if (error instanceof MailError && !error.retryable) return;
    throw error;
  }
}

export const passwordResetMailJob = defineJob({
  name: PASSWORD_RESET_MAIL_JOB,
  retryLimit: 3,
  retryDelaySeconds: 30,
  expireInSeconds: 120,
  handler: async () => sendPasswordReset,
});
