import { createHash } from "node:crypto";
import { getRootDb } from "@/core/db/root";
import { defineJob } from "@/core/jobs";
import { logger } from "@/core/kernel";
import { isMailActive, MailError, mailSettings, mailTranslator, sendMail, webUrl, type MailContent } from "@/core/mail";
import { consumeRateLimit, EMAIL_ADDRESS_RULE } from "@/core/rate-limit";
import { EMAIL_CHANGE_TTL_MS, EMAIL_VERIFY_TTL_MS, emailTokenHash, generateEmailToken } from "./email-links";
import { lockUser } from "./lock-user";

// Envío de los correos sobre el correo de una cuenta (docs/spec/01-nucleo.md, RF-NUC-176 y RF-NUC-177).
// Cada fila se RESERVA antes y se envía fuera de toda transacción. El token de un enlace nace al enviarlo.
// Mientras se envía, la fila puede haberse sustituido o anulado: lo que se anota después va condicionado a
// que siga siendo la misma y del mismo intento, y nunca se vuelve a crear.

export const ACCOUNT_EMAIL_JOB = "core.mail.accountEmail";
/** Ruta de la web que usa el enlace. El token va en el FRAGMENTO: no llega al servidor al abrirla. */
export const CONFIRM_EMAIL_PATH = "/confirm-email";

const MINUTE_MS = 60_000;
export const ACCOUNT_EMAIL_MAX_ATTEMPTS = 5;
/** Espera tras el intento `n` (desde 1): 1, 3, 9 y 27 minutos. Caben en la hora que vale un cambio. */
export const accountEmailRetryDelayMs = (attempt: number) => MINUTE_MS * 3 ** Math.max(0, attempt - 1);
/** Más que un pase entero, para que nadie la dé por abandonada antes de tiempo. */
const RESERVATION_MS = 5 * MINUTE_MS;
const MAX_MAILS = 50;
const MAX_PASS_MS = 2 * MINUTE_MS;

const NOTICES = ["NOTICE_REQUESTED", "NOTICE_CHANGED"];

export interface AccountEmailResult {
  sent: number;
  /** No se envían: anulados, de una cuenta desactivada, con otro correo o a una dirección que ya ha recibido demasiados. */
  skipped: number;
  retried: number;
  failed: number;
}

/** Reserva UNA fila que toca enviar. Los avisos, antes que los enlaces: que lleguen a tiempo de pararlo. */
async function claimNext(now: Date) {
  return getRootDb()
    .updateTable("core_account_email")
    .set((eb) => ({ attempts: eb("attempts", "+", 1), nextAttemptAt: new Date(now.getTime() + RESERVATION_MS), updatedAt: now }))
    .where("id", "=", (eb) =>
      eb
        .selectFrom("core_account_email")
        .select("id")
        .where("nextAttemptAt", "<=", now)
        .where("expiresAt", ">", now)
        .where("attempts", "<", ACCOUNT_EMAIL_MAX_ATTEMPTS)
        .orderBy((order) => order("kind", "in", NOTICES), "desc")
        .orderBy("createdAt")
        .orderBy("id")
        .limit(1)
        .forUpdate()
        .skipLocked(),
    )
    .returning(["id", "userId", "kind", "address", "attempts"])
    .executeTakeFirst();
}

type Claimed = NonNullable<Awaited<ReturnType<typeof claimNext>>>;
interface Prepared {
  locale: string | null;
  /** Solo en los enlaces. */
  token: string | null;
}

const isNotice = ({ kind }: Claimed) => NOTICES.includes(kind);

/**
 * ¿Cabe otro mensaje a esa dirección? La puede haber escrito cualquiera, así que el tope es por DIRECCIÓN, sea
 * de quien sea la cuenta. Se cuenta al enviar: una petición sustituida antes de salir no gasta nada. Los
 * enlaces y cada clase de aviso llevan cuenta aparte, para que nadie deje sin avisar a su dueño a base de
 * pedir enlaces. Los reintentos no vuelven a contar.
 */
async function hasAddressQuota(row: Claimed, now: Date): Promise<boolean> {
  if (row.attempts > 1) return true;
  const scope = isNotice(row) ? row.kind : "LINK";
  const address = createHash("sha256").update(row.address, "utf8").digest("hex");
  return (await consumeRateLimit(`email-address:${scope}:${address}`, EMAIL_ADDRESS_RULE, now)).allowed;
}

/** `null`: ya no hay que enviarlo. En un enlace, guarda el sha256 de su token nuevo. */
async function prepare(row: Claimed, now: Date): Promise<Prepared | null> {
  const root = getRootDb();
  if (isNotice(row)) {
    // También a una cuenta ya desactivada: avisar a la dirección anterior sigue teniendo sentido.
    const user = await root.selectFrom("core_user").select("locale").where("id", "=", row.userId).executeTakeFirst();
    return user ? { locale: user.locale, token: null } : null;
  }
  return root.transaction().execute(async (trx) => {
    const user = await lockUser(trx, row.userId);
    if (!user) return null;
    const { email, emailVerified, locale } = await trx.selectFrom("core_user").select(["email", "emailVerified", "locale"]).where("id", "=", row.userId).executeTakeFirstOrThrow();
    const isStale = user.isGuest || user.disabledAt !== null || (row.kind === "VERIFY" && (emailVerified || email !== row.address));
    if (isStale) {
      await trx.deleteFrom("core_account_email").where("id", "=", row.id).execute();
      return null;
    }
    const token = generateEmailToken();
    const ttlMs = row.kind === "VERIFY" ? EMAIL_VERIFY_TTL_MS : EMAIL_CHANGE_TTL_MS;
    const stored = await trx
      .updateTable("core_account_email")
      .set({ tokenHash: emailTokenHash(token), expiresAt: new Date(now.getTime() + ttlMs), updatedAt: now })
      .where("id", "=", row.id)
      .where("attempts", "=", row.attempts)
      .returning("id")
      .executeTakeFirst();
    return stored ? { locale, token } : null;
  });
}

function contentOf(row: Claimed, { locale: userLocale, token }: Prepared) {
  const { instanceName: instance } = mailSettings();
  const { locale, t } = mailTranslator(userLocale);
  const textOf = (mail: string) => (key: string) => t(`core.mail.${mail}.${key}`, { instance });
  let content: MailContent;
  if (token !== null) {
    const text = textOf(row.kind === "VERIFY" ? "emailVerify" : "emailChange");
    content = {
      subject: text("subject"),
      title: text("title"),
      paragraphs: [text("body"), text("expires")],
      action: { label: text("action"), url: webUrl(`${CONFIRM_EMAIL_PATH}#token=${token}`) },
      footer: [text("footer")],
    };
  } else {
    const isRequest = row.kind === "NOTICE_REQUESTED";
    const text = textOf(isRequest ? "emailChangeRequested" : "emailChanged");
    content = {
      subject: text("subject"),
      title: text("title"),
      paragraphs: [text("body"), text("warning")],
      ...(isRequest ? { action: { label: text("action"), url: webUrl("/account/security") } } : {}),
      footer: [text("footer")],
    };
  }
  return { locale, content };
}

/** La fila reservada, si sigue siendo la misma: ni sustituida ni reservada por otro. */
const ownRow = (row: Claimed, token: string | null) => ({ id: row.id, attempts: row.attempts, tokenHash: token === null ? null : emailTokenHash(token) });

async function discard(row: Claimed, token: string | null): Promise<void> {
  const own = ownRow(row, token);
  await getRootDb().deleteFrom("core_account_email").where("id", "=", own.id).where("attempts", "=", own.attempts).where("tokenHash", "is not distinct from", own.tokenHash).execute();
}

async function finish(row: Claimed, token: string | null, now: Date): Promise<void> {
  if (isNotice(row)) return discard(row, token);
  // El enlace se queda, esperando a que lo abran.
  const own = ownRow(row, token);
  await getRootDb().updateTable("core_account_email").set({ nextAttemptAt: null, updatedAt: now }).where("id", "=", own.id).where("attempts", "=", own.attempts).where("tokenHash", "is not distinct from", own.tokenHash).execute();
}

/** Otro intento más tarde. El enlace que no ha llegado a nadie no se queda vivo: el siguiente lleva otro token. */
async function postpone(row: Claimed, token: string | null, now: Date): Promise<void> {
  const own = ownRow(row, token);
  await getRootDb()
    .updateTable("core_account_email")
    .set({ tokenHash: null, nextAttemptAt: new Date(now.getTime() + accountEmailRetryDelayMs(row.attempts)), updatedAt: now })
    .where("id", "=", own.id)
    .where("attempts", "=", own.attempts)
    .where("tokenHash", "is not distinct from", own.tokenHash)
    .execute();
}

/**
 * Un pase de envío. Repetirlo, o ejecutarlo en dos procesos a la vez, no duplica correos. Sin correo
 * configurado no hace nada. Un fallo del servicio corta el pase: los demás esperan sin gastar un intento.
 */
export async function deliverAccountEmail({ now, signal }: { now: Date; signal?: AbortSignal | undefined }): Promise<AccountEmailResult> {
  const result: AccountEmailResult = { sent: 0, skipped: 0, retried: 0, failed: 0 };
  if (!isMailActive()) return result;
  const startedAt = performance.now();
  for (let count = 0; count < MAX_MAILS && !signal?.aborted && performance.now() - startedAt < MAX_PASS_MS; count += 1) {
    const row = await claimNext(now);
    if (!row) break;
    if (!(await hasAddressQuota(row, now))) {
      // El enlace sigue figurando como pendiente: quien lo pidió no puede notar que no ha salido.
      if (isNotice(row)) await discard(row, null);
      else await finish(row, null, now);
      result.skipped += 1;
      continue;
    }
    const prepared = await prepare(row, now);
    if (!prepared) {
      result.skipped += 1;
      continue;
    }
    const { token } = prepared;
    try {
      await sendMail({ to: row.address, ...contentOf(row, prepared), signal });
    } catch (error) {
      const failure = error instanceof MailError ? error : null;
      // Lo que no es un fallo de correo es nuestro (un texto, un enlace): no corta a los demás.
      if (!failure) logger.error({ job: ACCOUNT_EMAIL_JOB, err: error }, "no se ha podido preparar un correo de la cuenta");
      if (failure?.uncertain) {
        // Puede haber llegado: ni se anula ni se manda otro.
        await finish(row, token, now);
        result.sent += 1;
      } else if (failure?.retryable === false || row.attempts >= ACCOUNT_EMAIL_MAX_ATTEMPTS) {
        await discard(row, token);
        logger.warn({ job: ACCOUNT_EMAIL_JOB, kind: row.kind, code: failure?.code ?? null }, "se abandona un correo de la cuenta");
        result.failed += 1;
      } else {
        await postpone(row, token, now);
        result.retried += 1;
      }
      if (failure?.serviceDown) break;
      continue;
    }
    await finish(row, token, now);
    result.sent += 1;
  }
  return result;
}

export const accountEmailJob = defineJob({
  name: ACCOUNT_EMAIL_JOB,
  cron: "* * * * *",
  exclusive: true,
  // Cada fila lleva sus propios reintentos.
  retryLimit: 0,
  expireInSeconds: 300,
  handler: async () => async (_payload, run) => {
    const result = await deliverAccountEmail({ now: run.now, signal: run.signal });
    if (Object.values(result).some((count) => count > 0)) logger.info({ job: ACCOUNT_EMAIL_JOB, ...result }, "envío de correos de la cuenta");
  },
});
