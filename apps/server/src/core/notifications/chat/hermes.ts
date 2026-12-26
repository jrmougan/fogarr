import { createHmac } from "node:crypto";
import type { ChatErrorCode } from "@fogarr/core/contract";
import { postJson, PushHttpError } from "../push/http";
import { chatSettings } from "./state";

// Envío a Hermes (Nous Research) por su webhook con `deliver_only`: el texto llega a Telegram tal cual,
// sin pasar por el modelo. Comprobado contra el código de su v0.23.6.

const TIMEOUT_MS = 20_000;

/** Fallo de un envío. Solo un código: lo que diga Hermes no se guarda ni se registra. */
export class ChatError extends Error {
  constructor(
    readonly code: ChatErrorCode,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(code);
    this.name = "ChatError";
  }

  /** Con `REJECTED` o `WRONG_ROUTE`, repetir el mismo envío daría lo mismo. */
  get retryable(): boolean {
    return this.code !== "REJECTED" && this.code !== "WRONG_ROUTE";
  }

  /** No responde: tampoco lo hará para el siguiente destinatario. */
  get serviceDown(): boolean {
    return this.code === "CONNECTION" || this.code === "TIMEOUT";
  }
}

/** Ruta de cada perfil. En Hermes una ruta es de UN perfil, así que cada una lleva su nombre. */
export function hermesUrl(baseUrl: string, profile: string): string {
  // El perfil `default` se atiende sin prefijo, también si Hermes no sirve varios.
  return `${baseUrl}${profile === "default" ? "" : `/p/${profile}`}/webhooks/fogarr-${profile}`;
}

function toChatError(error: unknown): ChatError {
  if (!(error instanceof PushHttpError)) return new ChatError("UNEXPECTED");
  if (error.code === "TIMEOUT") return new ChatError("TIMEOUT");
  if (error.code === "NETWORK_ERROR") return new ChatError("CONNECTION");
  const { status } = error;
  // 200 sin JSON: ahí no está Hermes.
  if (status === null || status < 400) return new ChatError("WRONG_ROUTE");
  // Hermes responde el mismo 404 a un perfil o una ruta que no existen y a una firma que no vale.
  if (status === 401 || status === 403 || status === 404) return new ChatError("NOT_FOUND");
  if (status === 429 || status === 503) return new ChatError("BUSY", error.retryAfterSeconds);
  if (status >= 500) return new ChatError("DELIVERY");
  return new ChatError("REJECTED");
}

/**
 * Entrega un texto a la persona que habla con `profile`. Lanza `ChatError`.
 *
 * `deliveryId`: Hermes contesta `duplicate` durante una hora a uno que ya ha recibido. Repetirlo tras
 * un corte no duplica el aviso; pero lo recuerda también si la entrega falló (502), y entonces hay
 * que cambiarlo.
 */
export async function sendChat(message: { profile: string; deliveryId: string; text: string; signal?: AbortSignal | undefined }): Promise<void> {
  const { hermes, fetch } = chatSettings();
  if (!hermes) throw new ChatError("UNEXPECTED");
  let answer: unknown;
  try {
    answer = await postJson({
      fetch,
      url: hermesUrl(hermes.url, message.profile),
      body: { event_type: "notification", text: message.text },
      headers: (body) => {
        const timestamp = String(Math.floor(Date.now() / 1000));
        return {
          "x-request-id": message.deliveryId,
          "x-webhook-timestamp": timestamp,
          "x-webhook-signature-v2": createHmac("sha256", hermes.secret.reveal()).update(`${timestamp}.${body}`).digest("hex"),
        };
      },
      timeoutMs: TIMEOUT_MS,
      ...(message.signal ? { signal: message.signal } : {}),
    });
  } catch (error) {
    throw toChatError(error);
  }
  const status = (answer as { status?: unknown } | null)?.status;
  // `accepted` o `ignored`: la ruta existe, pero no entrega el texto tal cual (le falta `deliver_only`).
  if (status !== "delivered" && status !== "duplicate") throw new ChatError("WRONG_ROUTE");
}
