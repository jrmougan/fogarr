// Qué hace la cola con el fallo de un envío (RF-NUC-162; 05-clientes-y-api.md, apartado 6.4).
// Puro. Los errores llegan del cliente tipado (oRPC: `status`, `code`, `data`), de la subida
// nativa (`ApiCallError`, misma forma) o de la credencial (`DEVICE_REVOKED`, `NOT_PAIRED`,
// `REFRESH_UNAVAILABLE`).

export type FailureVerdict =
  /** Pasajero: vuelve a pendiente y se reintenta con espera creciente (o `Retry-After`). */
  | { kind: "transient"; code: string; status: number; retryAfterMs: number | null }
  /** El dispositivo ya no vale: se vacía la cola entera (RF-NUC-157). */
  | { kind: "revoked" }
  /** El objetivo ya no existe (404): se descarta sin molestar. */
  | { kind: "discard"; code: string; status: number }
  /** Definitivo: `FAILED`, sin reintento automático, con su motivo en «Pendientes». */
  | { kind: "failed"; code: string; status: number };

/** Primera espera tras un fallo pasajero; se duplica en cada intento hasta `MAX_RETRY_DELAY_MS`. */
export const BASE_RETRY_DELAY_MS = 5_000;
export const MAX_RETRY_DELAY_MS = 15 * 60_000;

interface ErrorFields {
  name: string;
  status: number;
  code: string | null;
  data: Record<string, unknown>;
}

function fieldsOf(error: unknown): ErrorFields {
  if (typeof error !== "object" || error === null) return { name: "", status: 0, code: null, data: {} };
  const record = error as Record<string, unknown>;
  const status = typeof record["status"] === "number" ? record["status"] : 0;
  const code = typeof record["code"] === "string" ? record["code"] : null;
  const data = typeof record["data"] === "object" && record["data"] !== null ? (record["data"] as Record<string, unknown>) : {};
  return { name: typeof record["name"] === "string" ? record["name"] : "", status, code, data };
}

function retryAfterOf(data: Record<string, unknown>): number | null {
  const seconds = data["retryAfterSeconds"];
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

export function classifyFailure(error: unknown): FailureVerdict {
  const { name, status, code, data } = fieldsOf(error);
  if (code === "DEVICE_REVOKED" || code === "NOT_PAIRED") return { kind: "revoked" };
  if (status === 0) {
    // Sin respuesta: la red (el `TypeError` de `fetch`, la tarea nativa) o una renovación
    // que no se pudo hacer. Cualquier otro error sin estado es un fallo local que no se
    // arregla reintentando (fichero desaparecido, respuesta que no se entiende).
    // `fetch failed`: el `FetchError` de `expo/fetch` o el `TypeError` de Node, si alguno llega
    // sin pasar por `networkFetch` (`@/core/api`).
    const message = error instanceof Error ? error.message : "";
    if (
      code === "NETWORK" ||
      code === "REFRESH_UNAVAILABLE" ||
      error instanceof TypeError ||
      name === "AbortError" ||
      message.startsWith("fetch failed")
    ) {
      return { kind: "transient", code: code ?? "NETWORK", status: 0, retryAfterMs: null };
    }
    return { kind: "failed", code: code ?? "UNKNOWN", status: 0 };
  }
  const reason = typeof data["reason"] === "string" ? data["reason"] : null;
  if (status === 401) {
    // La credencial ya se intentó renovar una vez dentro de la petición: se vuelve a probar luego.
    return { kind: "transient", code: code ?? "UNAUTHORIZED", status, retryAfterMs: null };
  }
  if (status === 404) return { kind: "discard", code: code ?? "NOT_FOUND", status };
  if (status === 409 && reason === "idempotency-in-progress") {
    // El envío anterior con la misma clave sigue en curso en el servidor.
    return { kind: "transient", code: "IDEMPOTENCY_IN_PROGRESS", status, retryAfterMs: retryAfterOf(data) };
  }
  if (status === 409 && reason === "idempotency-key-reused") return { kind: "failed", code: "IDEMPOTENCY_KEY_REUSED", status };
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return { kind: "transient", code: code ?? `HTTP_${status}`, status, retryAfterMs: retryAfterOf(data) };
  }
  // 426: la aplicación es demasiado antigua; la pantalla bloqueante ya está a la vista.
  if (status === 426) return { kind: "transient", code: code ?? "CLIENT_TOO_OLD", status, retryAfterMs: null };
  return { kind: "failed", code: code ?? `HTTP_${status}`, status };
}

/** Espera antes del intento número `attempt` (1, 2, 3…), o la que pidió el servidor. */
export function retryDelayMs(attempt: number, retryAfterMs: number | null): number {
  if (retryAfterMs !== null) return Math.min(Math.max(retryAfterMs, 1_000), MAX_RETRY_DELAY_MS);
  const exponent = Math.max(0, Math.min(attempt - 1, 20));
  return Math.min(BASE_RETRY_DELAY_MS * 2 ** exponent, MAX_RETRY_DELAY_MS);
}
