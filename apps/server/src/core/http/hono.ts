import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";
import { API_REVISION } from "@fogarr/api/revision";
import type { Locale } from "@fogarr/core/i18n";
import type { RuntimeEnv } from "@/core/config";
import { pickLocale, type TranslatorFactory } from "@/core/i18n";
import { checkCsrf } from "./csrf";
import { securityHeaders } from "./security-headers";

/** Registro mínimo de las piezas HTTP (el `logger` de `@/core/kernel` lo cumple). */
export interface HttpLogger {
  info(payload: object, message: string): void;
  warn(payload: object, message: string): void;
}

export interface HttpPiecesOptions {
  env: RuntimeEnv;
  logger: HttpLogger;
  translator: TranslatorFactory;
  defaultLocale: Locale;
}

/**
 * Piezas propias de Hono que `src/app.ts` monta (02-arquitectura-modular.md, apartado 2.1):
 * registro de peticiones, cabeceras de seguridad, CSRF, errores con el formato de la API,
 * IP del cliente y caché de los estáticos. Junto con `src/app.ts` y `src/main.ts`, este
 * directorio es el único código del servidor que importa `hono`.
 */
export function createHttpPieces({ env, logger, translator, defaultLocale }: HttpPiecesOptions) {
  /** Error con el formato nativo de la API (05-clientes-y-api.md, apartado 2.2, regla 5). */
  const apiError = (c: Context, code: string, status: 403 | 404 | 413) => {
    const locale = pickLocale({ acceptLanguage: c.req.header("accept-language"), fallback: defaultLocale });
    return c.json({ defined: false, code, status, message: translator(locale)(`errors.${code}`) }, status);
  };

  const requestLogger: MiddlewareHandler = async (c, next) => {
    const startedAt = performance.now();
    await next();
    // Solo la API: los estáticos no aportan nada al registro. Nunca la cadena de consulta
    // (puede llevar códigos de un solo uso).
    // El token de una invitación no llega aquí: `/i/{token}` es una ruta de la web (no se
    // registra) y la API lo recibe en el cuerpo.
    // El del feed ICS SÍ va en la ruta: `loggablePath` lo sustituye.
    if (!c.req.path.startsWith("/api/") || c.req.path === "/api/health") return;
    logger.info(
      {
        requestId: c.get("requestId") as string | undefined,
        method: c.req.method,
        path: loggablePath(c.req.path),
        status: c.res.status,
        ms: Math.round(performance.now() - startedAt),
      },
      "petición",
    );
  };

  /** El servidor responde siempre con la revisión de la API (05-clientes-y-api.md, 3.3). */
  const apiRevision: MiddlewareHandler = async (c, next) => {
    await next();
    c.res.headers.set("X-Fogarr-Api-Revision", String(API_REVISION));
  };

  /** CSRF de las peticiones con cookie (03-tenancy-y-seguridad.md, 5.1). No lee el cuerpo. */
  const csrfGuard: MiddlewareHandler = async (c, next) => {
    const verdict = checkCsrf(c.req.raw, env.publicOrigin);
    if (!verdict.ok) {
      logger.warn({ reason: verdict.reason, path: loggablePath(c.req.path) }, "petición rechazada por la protección CSRF");
      return apiError(c, "FORBIDDEN", 403);
    }
    return next();
  };

  /**
   * CSRF de `/api/auth/*` (Better Auth) y de las rutas solo web del contrato que crean una
   * cuenta o unen a un hogar: origen propio en TODA mutación, con o sin cookie, y cuerpo
   * JSON. En `/api/auth/*` se suma a la comprobación de origen del propio Better Auth.
   */
  const authCsrfGuard: MiddlewareHandler = async (c, next) => {
    const verdict = checkCsrf(c.req.raw, env.publicOrigin, { always: true });
    if (!verdict.ok) {
      logger.warn({ reason: verdict.reason, path: loggablePath(c.req.path) }, "petición rechazada por la protección CSRF");
      return apiError(c, "FORBIDDEN", 403);
    }
    return next();
  };

  /**
   * IP del cliente para el límite de peticiones: la de la conexión, o la primera de
   * `X-Forwarded-For` solo con `FOGARR_TRUST_PROXY=true`.
   */
  const clientIp = (c: Context): string | null => {
    if (env.trustProxy) {
      const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
      if (forwarded) return forwarded;
    }
    try {
      return getConnInfo(c).remote.address ?? null;
    } catch {
      // Sin conexión real (pruebas en memoria con `app.request`).
      return null;
    }
  };

  return {
    logger: requestLogger,
    securityHeaders: securityHeaders(env),
    apiRevision,
    csrfGuard,
    authCsrfGuard,
    clientIp,
    /** Respuesta de `bodyLimit` cuando el cuerpo supera `env.maxRequestBytes`. */
    payloadTooLarge: (c: Context) => apiError(c, "PAYLOAD_TOO_LARGE", 413),
    /** Nada bajo `/api` cae nunca en la web: 404 con el formato de error de la API. */
    apiNotFound: (c: Context) => apiError(c, "NOT_FOUND", 404),
    /** `/assets/*` lleva nombres con hash: se puede cachear para siempre. */
    cacheImmutable: cacheControl("public, max-age=31536000, immutable"),
    /** `index.html` y el resto de ficheros sin hash: siempre se revalidan. */
    cacheNever: cacheControl("no-cache"),
  };
}

/**
 * Rutas de la API cuyo último segmento es una credencial: el token de un feed ICS (RF-NUC-105),
 * `/api/v1/calendar/feed/{token}`. Se busca el tramo en cualquier parte y sin distinguir
 * mayúsculas: una variante rara de la ruta (dobles barras, otro prefijo) tampoco lo registra.
 */
const SECRET_PATH = /(\/calendar\/+feed)\/.*$/is;

/**
 * La ruta tal como se registra: el token de un feed ICS se sustituye por `[redactado]`, sea
 * válido o no (un token mal copiado puede ser casi el bueno). Función pura.
 */
export function loggablePath(path: string): string {
  return path.replace(SECRET_PATH, "$1/[redactado]");
}

/** Fija `Cache-Control` en las respuestas correctas de los estáticos que vienen detrás. */
function cacheControl(value: string): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (c.res.ok || c.res.status === 304) c.res.headers.set("Cache-Control", value);
  };
}

export type HttpPieces = ReturnType<typeof createHttpPieces>;
