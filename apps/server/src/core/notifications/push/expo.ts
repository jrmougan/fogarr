import { postJson, PushHttpError, type FetchLike } from "./http";
import type { PushMessage, PushProvider, PushReceipt, PushTicket } from "./provider";

// Servicio push de Expo (docs/arquitectura/05-clientes-y-api.md, apartado 5.4): un tercero
// gratuito, sin contrato ni acuerdo de nivel de servicio, que custodia las credenciales FCM y
// APNs de la aplicación publicada y entrega a Android e iOS.
//
// Adaptador propio sobre `fetch` (no `expo-server-sdk`): así la llamada saliente tiene las
// mismas garantías que el resto del servidor (tiempo máximo, sin redirecciones, respuesta
// acotada, errores sin contenido; ver `./http.ts`). Las direcciones son FIJAS: ninguna
// variable de entorno ni petición las cambia. Las pruebas inyectan su propio `fetch`.

export const EXPO_PUSH_SEND_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_PUSH_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";

/** Límite de Expo por petición de envío. */
export const EXPO_PUSH_BATCH_SIZE = 100;
/** Justificantes por consulta de recibos (el límite de Expo es 1000; su SDK usa 300). */
export const EXPO_RECEIPTS_BATCH_SIZE = 300;
/** Tiempo máximo de cada petición al servicio push. */
export const EXPO_TIMEOUT_MS = 15_000;

/** Un código de error de Expo, tal cual si tiene forma de identificador; si no, `UNKNOWN`. */
function errorCodeOf(value: unknown): string {
  const details = typeof value === "object" && value !== null ? (value as { details?: unknown }).details : undefined;
  const code = typeof details === "object" && details !== null ? (details as { error?: unknown }).error : undefined;
  return typeof code === "string" && /^[A-Za-z]{1,60}$/.test(code) ? code : "UNKNOWN";
}

function ticketOf(value: unknown): PushTicket {
  const ticket = typeof value === "object" && value !== null ? (value as { status?: unknown; id?: unknown }) : {};
  if (ticket.status === "ok" && typeof ticket.id === "string" && ticket.id.length > 0 && ticket.id.length <= 200) return { ok: true, id: ticket.id };
  return { ok: false, error: ticket.status === "error" ? errorCodeOf(value) : "UNKNOWN" };
}

function receiptOf(value: unknown): PushReceipt {
  const receipt = typeof value === "object" && value !== null ? (value as { status?: unknown }) : {};
  return receipt.status === "ok" ? { ok: true } : { ok: false, error: errorCodeOf(value) };
}

/**
 * Con *tokens* de varios proyectos de Expo en la misma petición (aplicaciones compiladas por
 * su cuenta, `docs/instalacion/compilar-la-aplicacion.md`), Expo rechaza el lote entero con
 * `PUSH_TOO_MANY_EXPERIENCE_IDS` y dice qué *tokens* son de cada proyecto. Devuelve esos
 * grupos (o `null` si el error es otro).
 */
function experienceGroups(error: PushHttpError): string[][] | null {
  if (error.status !== 400 || typeof error.body !== "object" || error.body === null) return null;
  const errors = (error.body as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return null;
  const found = errors.find((item: unknown) => typeof item === "object" && item !== null && (item as { code?: unknown }).code === "PUSH_TOO_MANY_EXPERIENCE_IDS") as
    | { details?: unknown }
    | undefined;
  if (!found || typeof found.details !== "object" || found.details === null) return null;
  const groups = Object.values(found.details as Record<string, unknown>)
    .filter((tokens): tokens is unknown[] => Array.isArray(tokens))
    .map((tokens) => tokens.filter((token): token is string => typeof token === "string"));
  return groups.length > 1 ? groups : null;
}

export interface ExpoPushProviderOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
}

export function createExpoPushProvider(options: ExpoPushProviderOptions = {}): PushProvider {
  const fetcher: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? EXPO_TIMEOUT_MS;

  async function sendOnce(messages: readonly PushMessage[], signal?: AbortSignal): Promise<PushTicket[]> {
    const body = messages.map((message) => ({
      to: message.to,
      title: message.title,
      body: message.body,
      data: message.data,
      sound: "default",
      // Canal de Android que crea la aplicación al arrancar (`apps/mobile/src/core/push`).
      channelId: "default",
    }));
    const json = await postJson({ fetch: fetcher, url: EXPO_PUSH_SEND_URL, body, timeoutMs, ...(signal ? { signal } : {}) });
    const data = typeof json === "object" && json !== null ? (json as { data?: unknown }).data : undefined;
    if (!Array.isArray(data) || data.length !== messages.length) throw new PushHttpError("INVALID_ENVELOPE", 200);
    return data.map(ticketOf);
  }

  return {
    batchSize: EXPO_PUSH_BATCH_SIZE,
    receiptsBatchSize: EXPO_RECEIPTS_BATCH_SIZE,

    async send(messages, signal) {
      if (messages.length === 0) return [];
      if (messages.length > EXPO_PUSH_BATCH_SIZE) throw new Error(`Como mucho ${EXPO_PUSH_BATCH_SIZE} mensajes por envío`);
      try {
        return await sendOnce(messages, signal);
      } catch (error) {
        const groups = error instanceof PushHttpError ? experienceGroups(error) : null;
        if (!groups) throw error;
        // Un envío por proyecto; un *token* que Expo no ha puesto en ningún grupo no se envía.
        const results: PushTicket[] = messages.map(() => ({ ok: false, error: "UNKNOWN" }));
        for (const group of groups) {
          const wanted = new Set(group);
          const indexes = messages.flatMap((message, index) => (wanted.has(message.to) ? [index] : []));
          if (indexes.length === 0) continue;
          const tickets = await sendOnce(
            indexes.map((index) => messages[index] as PushMessage),
            signal,
          );
          indexes.forEach((index, position) => {
            results[index] = tickets[position] ?? { ok: false, error: "UNKNOWN" };
          });
        }
        return results;
      }
    },

    async receipts(ids, signal) {
      const result = new Map<string, PushReceipt>();
      if (ids.length === 0) return result;
      if (ids.length > EXPO_RECEIPTS_BATCH_SIZE) throw new Error(`Como mucho ${EXPO_RECEIPTS_BATCH_SIZE} justificantes por consulta`);
      const json = await postJson({ fetch: fetcher, url: EXPO_PUSH_RECEIPTS_URL, body: { ids }, timeoutMs, ...(signal ? { signal } : {}) });
      const data = typeof json === "object" && json !== null ? (json as { data?: unknown }).data : undefined;
      if (typeof data !== "object" || data === null || Array.isArray(data)) throw new PushHttpError("INVALID_ENVELOPE", 200);
      const wanted = new Set(ids);
      for (const [id, receipt] of Object.entries(data as Record<string, unknown>)) {
        if (wanted.has(id)) result.set(id, receiptOf(receipt));
      }
      return result;
    },
  };
}
