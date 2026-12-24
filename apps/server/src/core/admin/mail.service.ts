import type { AdminMailTestOutput } from "@fogarr/core/contract";
import { FeatureDisabledError, RateLimitedError } from "@fogarr/core/kernel";
import { getRootDb } from "@/core/db/root";
import { requireInstanceAdmin } from "@/core/instance";
import { isMailActive, MailError, mailSettings, mailTranslator, sendMail } from "@/core/mail";
import { consumeRateLimit, TEST_MAIL_RULE } from "@/core/rate-limit";
import type { AdminCall } from "./config";

/** Quien la pide espera la respuesta. */
const TEST_MAIL_TIMEOUT_MS = 20_000;

/** Correo de prueba (docs/spec/01-nucleo.md, RF-NUC-05): solo al correo guardado de quien lo pide. Que no salga es una respuesta, no un error. */
export async function sendTestMail(call: AdminCall): Promise<AdminMailTestOutput> {
  const byUserId = await requireInstanceAdmin(call.actor);
  if (!isMailActive()) throw new FeatureDisabledError("Esta instancia no envía correo");
  const verdict = await consumeRateLimit(`admin-mail-test:${byUserId}`, TEST_MAIL_RULE, call.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados correos de prueba", { retryAfterSeconds: verdict.retryAfterSeconds });

  const user = await getRootDb().selectFrom("core_user").select(["email", "locale"]).where("id", "=", byUserId).executeTakeFirstOrThrow();
  const to = user.email ?? "";
  const { locale, t } = mailTranslator(user.locale);
  const text = (key: string) => t(`core.mail.test.${key}`, { instance: mailSettings().instanceName });
  try {
    await sendMail({ to, locale, signal: AbortSignal.timeout(TEST_MAIL_TIMEOUT_MS), content: { subject: text("subject"), title: text("title"), paragraphs: [text("body")] } });
    return { sent: true, to, error: null };
  } catch (error) {
    if (!(error instanceof MailError)) throw error;
    return { sent: false, to, error: error.code };
  }
}
