// Llamadas HTTP salientes al proveedor de SSO (descubrimiento, canje y `userinfo`). Garantías:
//  - siempre con un tiempo máximo, también para leer el cuerpo;
//  - sin seguir redirecciones: ni el secreto del cliente ni un token viajan a otro anfitrión;
//  - la respuesta se lee con tope de tamaño, sin fiarse de `Content-Length`;
//  - de un fallo solo sale un código (`TIMEOUT`, `NETWORK_ERROR`, `HTTP_<n>`…): nunca el mensaje
//    de `fetch`, la petición ni el cuerpo de la respuesta, que pueden llevar códigos y tokens.

export const OIDC_TIMEOUT_MS = 8_000;
/** Un descubrimiento o unos tokens ocupan unos pocos kB. */
export const MAX_RESPONSE_BYTES = 256 * 1024;

export class OidcHttpError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "OidcHttpError";
  }
}

async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new OidcHttpError("RESPONSE_TOO_LARGE");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

/** JSON de una respuesta 2xx, sin validar; cualquier otra cosa es un `OidcHttpError`. */
export async function fetchJson(url: string, init: Pick<RequestInit, "method" | "headers" | "body"> = {}, timeoutMs = OIDC_TIMEOUT_MS): Promise<unknown> {
  const signal = AbortSignal.timeout(timeoutMs);
  let text: string;
  try {
    const response = await fetch(url, { ...init, redirect: "error", signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new OidcHttpError(`HTTP_${response.status}`);
    }
    text = await readLimited(response);
  } catch (error) {
    if (error instanceof OidcHttpError) throw error;
    throw new OidcHttpError(signal.aborted ? "TIMEOUT" : "NETWORK_ERROR");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new OidcHttpError("INVALID_JSON");
  }
}
