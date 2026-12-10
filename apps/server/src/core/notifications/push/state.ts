import type { Locale } from "@fogarr/core/i18n";
import type { TranslatorFactory } from "@/core/i18n";
import { logger } from "@/core/kernel";
import type { PushProvider } from "./provider";

// Configuración del canal `PUSH` (docs/spec/01-nucleo.md, RF-NUC-91). Sin configurar, el canal
// está APAGADO: ni se marca nada para entregar ni se llama a ningún servicio externo. La
// configura `src/bootstrap.ts` con el entorno (`FOGARR_PUSH`, `FOGARR_PUSH_CONTENT`); las
// pruebas, con un proveedor sobre un `fetch` falso.

export const PUSH_DELIVER_JOB = "core.notifications.deliver";
export const PUSH_RECEIPTS_JOB = "core.notifications.receipts";
export const PUSH_TEST_JOB = "core.notifications.testPush";

export interface PushSettings {
  /** `FOGARR_PUSH`. Con `off` el servidor no llama a ningún servicio externo. */
  mode: "expo" | "off";
  /** `FOGARR_PUSH_CONTENT`: `generic` (por defecto) o `full`. */
  content: "generic" | "full";
  provider: PushProvider | null;
  /** Traductor del servidor: el aviso va en el idioma del destinatario. */
  translator: TranslatorFactory | null;
  defaultLocale: Locale;
  /** Encola un trabajo; `null` si la cola no está en marcha. */
  enqueue: (job: string, payload: Record<string, unknown>) => Promise<string | null>;
  /**
   * Esperas de los avisos a la cola que siguen a un `notify()` con algo que entregar. Hay
   * varios porque `notify()` ocurre ANTES de que la transacción se confirme. `[]`: sin
   * avisos (pruebas): solo el trabajo de cada minuto o la llamada directa.
   */
  kickDelaysMs: readonly number[];
}

const OFF: PushSettings = {
  mode: "off",
  content: "generic",
  provider: null,
  translator: null,
  defaultLocale: "es",
  enqueue: async () => null,
  kickDelaysMs: [],
};

let settings: PushSettings = OFF;

/** La llama `src/bootstrap.ts` (y las pruebas). Lo que no se indica vuelve a su valor apagado. */
export function configurePush(next: Partial<PushSettings>): void {
  stopPushKicks();
  settings = { ...OFF, kickDelaysMs: [500, 3_000, 15_000], ...next };
}

export function pushSettings(): PushSettings {
  return settings;
}

/** ¿Hay que preparar avisos push? Solo con `FOGARR_PUSH=expo` y un proveedor. */
export function isPushActive(): boolean {
  return settings.mode === "expo" && settings.provider !== null;
}

let timer: NodeJS.Timeout | undefined;
let generation = 0;

function schedule(mine: number, step: number): void {
  const delay = settings.kickDelaysMs[step];
  if (delay === undefined) return;
  timer = setTimeout(() => {
    void settings
      .enqueue(PUSH_DELIVER_JOB, {})
      .catch((error: unknown) => {
        logger.warn({ job: PUSH_DELIVER_JOB, err: error instanceof Error ? error.name : "Error" }, "no se ha podido encolar la entrega push: la hará el pase de cada minuto");
      })
      .then(() => {
        if (mine === generation) schedule(mine, step + 1);
      });
  }, delay);
  timer.unref();
}

/** Pide a la cola un pase de entrega (varios, por si la transacción aún no se ha confirmado). */
export function kickPushDelivery(): void {
  if (!isPushActive()) return;
  generation += 1;
  clearTimeout(timer);
  schedule(generation, 0);
}

/** Cancela los avisos programados (parada del proceso). Lo pendiente queda en la tabla. */
export function stopPushKicks(): void {
  generation += 1;
  clearTimeout(timer);
  timer = undefined;
}
