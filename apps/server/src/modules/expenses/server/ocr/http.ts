import { OcrProviderError } from "./provider";

// Llamada HTTP saliente de los proveedores de OCR. Es el ÚNICO sitio del módulo que usa
// `fetch`. Garantías (docs/spec/02-gastos.md, RF-GAS-22 y RNF de seguridad):
//  - siempre con `AbortSignal` (tiempo máximo y cancelación del cliente);
//  - sin seguir redirecciones (`redirect: "error"`): la clave no viaja a otro anfitrión;
//  - la respuesta se lee con tope de tamaño, sin fiarse de `Content-Length`;
//  - de un error solo salen el código, el estado HTTP y 300 caracteres SANEADOS del cuerpo
//    del error; nunca el mensaje de `fetch` (puede citar la URL), la petición ni un 2xx.

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Tope de la respuesta de un proveedor: 1 MiB (un ticket de 300 líneas ocupa unos 30 kB). */
export const MAX_RESPONSE_BYTES = 1_048_576;
/** Caracteres del cuerpo de un ERROR del proveedor que se registran (RF-GAS-22 CA4). */
export const ERROR_BODY_CHARS = 300;
/** De un cuerpo de error solo se leen los primeros 8 kB. */
const ERROR_BODY_BYTES = 8192;

/**
 * Recorte registrable del cuerpo de un error. Quita los secretos configurados, cualquier
 * `Bearer …`, las tiras largas tipo base64 (la imagen, si el proveedor devolviese la
 * petición) y los caracteres de control, y corta a 300 caracteres.
 */
export function sanitizeErrorBody(body: string, secrets: readonly string[]): string {
  let text = body;
  for (const secret of secrets) if (secret.length > 0) text = text.split(secret).join("[clave]");
  text = text
    .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [clave]")
    .replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=_-]*/gi, "[imagen]")
    .replace(/[A-Za-z0-9+/=_-]{40,}/g, "[omitido]")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(text).slice(0, ERROR_BODY_CHARS).join("");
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

export interface PostJsonOptions {
  fetch: FetchLike;
  url: string;
  /** Cabeceras con la credencial. Nunca se registran. */
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
  /** Valores que no pueden aparecer en el recorte del error (las claves configuradas). */
  secrets: readonly string[];
}

/**
 * `POST` de JSON a un proveedor; devuelve el JSON de la respuesta (sin validar).
 * Lanza `OcrProviderError` con un código sin contenido en cualquier fallo. Si la señal se
 * abortó, el fallo es `TIMEOUT` (quien llama distingue tiempo agotado de cancelación
 * mirando su propia señal).
 */
export async function postJson(options: PostJsonOptions): Promise<unknown> {
  let response: Response;
  try {
    response = await options.fetch(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...options.headers },
      body: JSON.stringify(options.body),
      signal: options.signal,
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  } catch {
    // El mensaje original se descarta a propósito.
    throw new OcrProviderError(options.signal.aborted ? "TIMEOUT" : "NETWORK_ERROR");
  }
  try {
    if (!response.ok) {
      const { text } = await readLimited(response, ERROR_BODY_BYTES);
      throw new OcrProviderError(`HTTP_${response.status}`, response.status, sanitizeErrorBody(text, options.secrets));
    }
    const { text, exceeded } = await readLimited(response, MAX_RESPONSE_BYTES);
    if (exceeded) throw new OcrProviderError("RESPONSE_TOO_LARGE", response.status);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new OcrProviderError("INVALID_ENVELOPE", response.status);
    }
  } catch (error) {
    if (error instanceof OcrProviderError) throw error;
    throw new OcrProviderError(options.signal.aborted ? "TIMEOUT" : "NETWORK_ERROR");
  }
}
