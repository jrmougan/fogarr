import type { Locale } from "@fogarr/core/i18n";
import type { HermesEnv } from "@/core/config";
import type { TranslatorFactory } from "@/core/i18n";
import { createKicker } from "../kick";
import type { FetchLike } from "../push/http";

// Configuración del canal `CHAT` (docs/spec/01-nucleo.md, RF-NUC-178): avisos en Telegram a través
// del Hermes de quien aloja la instancia. Sin `FOGARR_HERMES_URL` está APAGADO: ni se marca nada para
// entregar ni se llama a nadie. La dirección es de la instancia: ningún usuario escribe una.

export const CHAT_DELIVER_JOB = "core.notifications.chat";

export interface ChatSettings {
  hermes: HermesEnv | null;
  fetch: FetchLike;
  /** `FOGARR_URL`: el aviso lleva el enlace a la web. */
  publicUrl: string;
  translator: TranslatorFactory | null;
  defaultLocale: Locale;
  enqueue: (job: string, payload: Record<string, unknown>) => Promise<string | null>;
  /** Como en `PushSettings`: `notify()` ocurre antes de confirmarse la transacción. */
  kickDelaysMs: readonly number[];
}

const OFF: ChatSettings = { hermes: null, fetch, publicUrl: "", translator: null, defaultLocale: "es", enqueue: async () => null, kickDelaysMs: [] };

let settings: ChatSettings = OFF;

/** La llama `src/bootstrap.ts` (y las pruebas). Lo que no se indica vuelve a su valor apagado. */
export function configureChat(next: Partial<ChatSettings>): void {
  kicker.stop();
  settings = { ...OFF, kickDelaysMs: [500, 3_000, 15_000], ...next };
}

export const chatSettings = (): ChatSettings => settings;
export const isChatActive = (): boolean => settings.hermes !== null;

const kicker = createKicker({ job: CHAT_DELIVER_JOB, enqueue: (job) => settings.enqueue(job, {}), delaysMs: () => settings.kickDelaysMs });

export function kickChatDelivery(): void {
  if (isChatActive()) kicker.kick();
}
