/**
 * Protección CSRF de la API (03-tenancy-y-seguridad.md, apartado 5.1), capas 2 y 3. La
 * capa 1 (cookie `SameSite=Lax` y ninguna mutación por `GET`) la dan Better Auth y el contrato.
 *
 * Solo afecta a las peticiones con CREDENCIALES AMBIENTALES: las que el navegador adjunta
 * solo (la cookie de sesión). Las que traen `Authorization: Bearer` (aplicación, claves de
 * API) quedan exentas: esa cabecera no la puede poner otra web.
 *
 * No se usa `hono/csrf`: solo cubre los tipos de contenido de formulario.
 */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const ALLOWED_CONTENT_TYPES = ["application/json", "multipart/form-data"];

export type CsrfVerdict = { ok: true } | { ok: false; reason: "origin" | "content-type" };

export interface CsrfOptions {
  /**
   * Exige el origen propio en TODA mutación, lleve o no cookie o `Authorization`. Es el modo
   * de `/api/auth/*`: esas rutas solo las usa la web y son las que FIJAN la cookie, así que
   * otra web tampoco debe poder iniciar una sesión en el navegador de la víctima («login CSRF»).
   */
  always?: boolean;
}

export function checkCsrf(request: Request, publicOrigin: string, options: CsrfOptions = {}): CsrfVerdict {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return { ok: true };
  if (!options.always) {
    // Si hay cabecera `Authorization`, la cookie se ignora (05-clientes-y-api.md, apartado 4.6).
    if (request.headers.has("authorization")) return { ok: true };
    if (!request.headers.has("cookie")) return { ok: true };
  }

  // (2) `Origin` igual al origen de FOGARR_URL; si el navegador no la envía, se exige
  //     `Sec-Fetch-Site: same-origin`.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    if (origin !== publicOrigin) return { ok: false, reason: "origin" };
  } else if (request.headers.get("sec-fetch-site") !== "same-origin") {
    return { ok: false, reason: "origin" };
  }

  // (3) El cuerpo solo puede ser JSON o multipart: nunca `text/plain` ni
  //     `application/x-www-form-urlencoded`, que un formulario de otra web puede enviar.
  const contentType = request.headers.get("content-type");
  if (contentType !== null) {
    const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!ALLOWED_CONTENT_TYPES.includes(mediaType)) return { ok: false, reason: "content-type" };
  }
  return { ok: true };
}
