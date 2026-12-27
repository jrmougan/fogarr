// Llamada HTTP saliente al servicio push y a Hermes (`../chat`). Es el ÚNICO sitio de `@/core/notifications` que
// usa `fetch`. Garantías (docs/spec/01-nucleo.md, RF-NUC-91; RNF-NUC-02 y RNF-NUC-06):
//  - siempre con `AbortSignal` y un tiempo máximo propio;
//  - sin seguir redirecciones (`redirect: "error"`): los *tokens* no viajan a otro anfitrión;
//  - la respuesta se lee con tope de tamaño, sin fiarse de `Content-Length`;
//  - de un fallo solo sale un código sin contenido (`TIMEOUT`, `NETWORK_ERROR`, `HTTP_<n>`,
//    `RESPONSE_TOO_LARGE`, `INVALID_ENVELOPE`): nunca el mensaje de `fetch`, la petición (que
//    lleva los *tokens* push) ni el cuerpo de la respuesta.

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Tope de la respuesta del servicio push: 1 MiB (100 justificantes ocupan unos 10 kB). */
export const MAX_RESPONSE_BYTES = 1_048_576;
/** Del cuerpo de un error solo se leen los primeros 64 kB (para el detalle de un 400). */
const ERROR_BODY_BYTES = 65_536;

export class PushHttpError extends Error {
  constructor(
    /** Código sin contenido: `TIMEOUT`, `NETWORK_ERROR`, `HTTP_429`, `RESPONSE_TOO_LARGE`… */
    readonly code: string,
    readonly status: number | null = null,
    /** Cuerpo de un error 4xx ya interpretado como JSON (o `null`). Nunca se registra. */
    readonly body: unknown = null,
    /** Segundos de `Retry-After`, si los hay. */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(code);
    this.name = "PushHttpError";
  }

  /** ¿Merece la pena volver a intentarlo más tarde? Red, tiempo agotado, 429 y 5xx. */
  get retryable(): boolean {
    return this.code === "TIMEOUT" || this.code === "NETWORK_ERROR" || this.status === 429 || (this.status !== null && this.status >= 500);
  }
}

/** Lee el cuerpo hasta `limit` bytes. `exceeded` dice si había más. */
async function readLimited(response: Response, limit: number): Promise<{ text: string; exceeded: boolean }> {
  if (!response.body) return { text: "", exceeded: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let exceeded = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > limit) {
        chunks.push(value.subarray(0, limit - size));
        size = limit;
        exceeded = true;
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return { text: Buffer.concat(chunks, size).toString("utf8"), exceeded };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function retryAfterOf(response: Response): number | null {
  const value = response.headers.get("retry-after");
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 24 * 60 * 60);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, Math.min(Math.ceil((date - Date.now()) / 1000), 24 * 60 * 60));
}

export interface PostJsonOptions {
  fetch: FetchLike;
  url: string;
  body: unknown;
  /** Cabeceras propias, a partir del cuerpo tal como se envía (una firma). */
  headers?: (body: string) => Record<string, string>;
  /** Tiempo máximo de la petición. */
  timeoutMs: number;
  /** Cancelación de quien llama (parada del proceso). */
  signal?: AbortSignal;
}

/**
 * `POST` de JSON; devuelve el JSON de la respuesta (sin validar). Lanza `PushHttpError` con
 * un código sin contenido en cualquier fallo.
 */
export async function postJson(options: PostJsonOptions): Promise<unknown> {
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]) : AbortSignal.timeout(options.timeoutMs);
  const body = JSON.stringify(options.body);
  let response: Response;
  try {
    response = await options.fetch(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "accept-encoding": "gzip, deflate", ...options.headers?.(body) },
      body,
      signal,
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  } catch {
    // El mensaje original se descarta a propósito: puede citar la URL o la petición.
    throw new PushHttpError(signal.aborted ? "TIMEOUT" : "NETWORK_ERROR");
  }
  try {
    if (!response.ok) {
      const { text } = await readLimited(response, ERROR_BODY_BYTES);
      throw new PushHttpError(`HTTP_${response.status}`, response.status, parseJson(text), retryAfterOf(response));
    }
    const { text, exceeded } = await readLimited(response, MAX_RESPONSE_BYTES);
    if (exceeded) throw new PushHttpError("RESPONSE_TOO_LARGE", response.status);
    const json = parseJson(text);
    if (json === null) throw new PushHttpError("INVALID_ENVELOPE", response.status);
    return json;
  } catch (error) {
    if (error instanceof PushHttpError) throw error;
    throw new PushHttpError(signal.aborted ? "TIMEOUT" : "NETWORK_ERROR");
  }
}
