import type { MailErrorCode } from "@fogarr/core/contract";
import type { Locale } from "@fogarr/core/i18n";
import { pickLocale, type Translate, type TranslatorFactory } from "@/core/i18n";
import { readInstanceSetting, writeInstanceSetting } from "@/core/instance";
import { getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";
import { composeMail, type MailContent } from "./compose";
import { MailError, mailErrorOf } from "./errors";
import type { MailTransport } from "./transport";

// Correo opcional (docs/spec/01-nucleo.md, RF-NUC-92). Sin configurar está APAGADO: nadie prepara ni
// envía nada. Lo configura `src/bootstrap.ts`; las pruebas, con un servidor SMTP falso y local.
//
// Al registro solo van códigos: nunca una dirección, un asunto, un texto ni un enlace.

export interface MailSettings {
  /** `null`: esta instancia no envía correo. */
  transport: MailTransport | null;
  /** `FOGARR_URL`, sin barra final. */
  publicUrl: string;
  /** `FOGARR_INSTANCE_NAME`: cómo se llama fogarr para quien recibe el correo. */
  instanceName: string;
  translator: TranslatorFactory;
  defaultLocale: Locale;
  /** Los correos y la clave viajan sin cifrar fuera de la red local. */
  insecure: boolean;
  /** Encola un trabajo; `null` si la cola no está en marcha. */
  enqueue: (job: string, payload: Record<string, unknown>) => Promise<string | null>;
}

const OFF: MailSettings = { transport: null, publicUrl: "", instanceName: "fogarr", translator: () => (key) => key, defaultLocale: "es", insecure: false, enqueue: async () => null };
let settings: MailSettings = OFF;

/** La llama `src/bootstrap.ts` (y las pruebas). Lo que no se indica vuelve a su valor apagado. */
export function configureMail(next: Partial<MailSettings>): void {
  settings = { ...OFF, ...next };
}

export const isMailActive = () => settings.transport !== null;
export const mailSettings = (): Readonly<MailSettings> => settings;

/** Idioma de un destinatario con cuenta, y su traductor. */
export function mailTranslator(userLocale: string | null): { locale: Locale; t: Translate } {
  const locale = pickLocale({ userLocale, fallback: settings.defaultLocale });
  return { locale, t: settings.translator(locale) };
}

/** Dirección completa de una ruta de la web (`/h/…`, `/account/…`). */
export function webUrl(path: string): string {
  if (!/^\/(?!\/)/.test(path)) throw new Error("Ruta de correo no válida");
  return `${settings.publicUrl}${path}`;
}

/** Clave de `core_instance_setting` con el resultado de los últimos envíos. */
const STATE_SETTING = "mailState";

export interface MailState {
  sentAt: string | null;
  /** El primer fallo desde el último envío correcto, con el motivo más reciente. */
  failure: { at: string; code: MailErrorCode } | null;
}

export async function readMailState(): Promise<MailState> {
  const value = (await readInstanceSetting(STATE_SETTING)) as Partial<MailState> | null;
  return { sentAt: value?.sentAt ?? null, failure: value?.failure ?? null };
}

/** Lo que enseña `/admin/status`. Que no se pueda anotar no cambia si el correo ha salido. */
async function recordOutcome(error: MailError | null): Promise<void> {
  try {
    const at = new Date();
    const previous = error ? await readMailState() : null;
    const state: MailState = error ? { sentAt: previous?.sentAt ?? null, failure: { at: previous?.failure?.at ?? at.toISOString(), code: error.code } } : { sentAt: at.toISOString(), failure: null };
    await writeInstanceSetting(getRootDb(), STATE_SETTING, state, at);
  } catch (err) {
    logger.error({ err }, "no se ha podido anotar el resultado de un envío de correo");
  }
}

export interface SendMailInput {
  to: string;
  locale: Locale;
  content: MailContent;
  signal?: AbortSignal | undefined;
}

/**
 * Envía UN correo ahora. Lanza `MailError` si no sale. NUNCA dentro de una transacción ni con filas
 * bloqueadas: puede tardar lo que tarde el servidor de otro.
 */
export async function sendMail({ to, locale, content, signal }: SendMailInput): Promise<void> {
  const { transport } = settings;
  if (!transport) throw new MailError("UNEXPECTED", false);
  const mail = { to, ...composeMail(content, locale) };
  try {
    await transport.send(mail, { signal });
  } catch (cause) {
    const error = mailErrorOf(cause);
    logger.warn({ code: error.code, retryable: error.retryable }, "no se ha podido enviar un correo");
    if (error.serviceDown) await recordOutcome(error);
    throw error;
  }
  await recordOutcome(null);
}
