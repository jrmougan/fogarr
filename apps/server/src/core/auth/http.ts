import type { SsoError } from "@fogarr/core/contract";
import type { Locale } from "@fogarr/core/i18n";
import { pickLocale, type TranslatorFactory } from "@/core/i18n";
import { logger } from "@/core/kernel";
import {
  clientKey,
  consumeRateLimit,
  SIGN_IN_RULE,
  SSO_RULE,
  TWO_FACTOR_VERIFY_RULE,
  type RateLimitRule,
  type RateLimitVerdict,
} from "@/core/rate-limit";
import { SSO_PROVIDER_ID, SsoUnavailableError } from "./oidc";
import { SECURE_COOKIE_PREFIX, SESSION_COOKIE } from "./resolve-actor";

/**
 * Rutas de Better Auth que la web usa HOY. Todo lo demás bajo `/api/auth/*` responde 404
 * aunque Better Auth lo tenga. El registro, el perfil, la contraseña y la GESTIÓN del segundo
 * factor NO se abren aquí: van por el contrato propio (`@/core/users`).
 */
export const EXPOSED_AUTH_ROUTES: readonly string[] = [
  "POST /sign-in/email",
  "POST /sign-out",
  // Segundo paso del inicio de sesión (RF-NUC-15).
  "POST /two-factor/verify-totp",
  "POST /two-factor/verify-backup-code",
];

/** Solo con un proveedor de SSO configurado (RF-NUC-16); sin él, 404 como cualquier otra. */
export const SSO_AUTH_ROUTES: readonly string[] = ["POST /sign-in/social", "POST /link-social", `GET /callback/${SSO_PROVIDER_ID}`];

export const AUTH_BASE_PATH = "/api/auth";

export interface AuthHttpOptions {
  /** `auth.handler` de Better Auth. */
  handler(request: Request): Promise<Response>;
  /** Manejador de las rutas de SSO (`AuthService.ssoHandler`); `null` u omitido, no hay SSO. */
  ssoHandler?: ((request: Request) => Promise<Response>) | null;
  /** `FOGARR_URL` sin barra final: a dónde vuelve el navegador tras el SSO. */
  publicUrl: string;
  translator: TranslatorFactory;
  defaultLocale: Locale;
  now(): Date;
  /** Por defecto, el límite persistente de `@/core/rate-limit`. */
  consume?: (key: string, rule: RateLimitRule, now: Date) => Promise<RateLimitVerdict>;
}

export interface AuthHttpHandler {
  handle(request: Request, context: { clientIp: string | null; requestId?: string }): Promise<Response>;
}

/** Códigos de Better Auth y de OAuth → lista cerrada de la web. Cualquier otro es `failed`. */
const SSO_ERROR_BY_CODE: Readonly<Record<string, SsoError>> = {
  signup_disabled: "not_allowed",
  account_not_linked: "not_linked",
  email_not_found: "email_unverified",
  unable_to_link_account: "email_unverified",
  email_does_not_match: "email_mismatch",
  account_already_linked_to_different_user: "already_linked",
  access_denied: "cancelled",
  state_mismatch: "expired",
  state_not_found: "expired",
  state_invalid: "expired",
};

/**
 * Ruta interna pedida por la web, como URL absoluta de este origen; `/` si no lo es. Nunca sale
 * de `FOGARR_URL`: el destino tras el SSO no puede ser una redirección abierta.
 */
export function internalUrl(value: unknown, publicUrl: string): URL {
  const home = new URL("/", publicUrl);
  if (typeof value !== "string" || value.length > 2000 || !value.startsWith("/") || /^\/[/\\]/.test(value)) return home;
  if (!URL.canParse(value, publicUrl)) return home;
  const url = new URL(value, publicUrl);
  return url.origin === home.origin && !url.pathname.startsWith("//") && !url.pathname.startsWith("/api/") ? url : home;
}

/**
 * Sustituye en la vuelta del proveedor `error` y `error_description` (texto que puede venir de
 * fuera) por `ssoError`, con un valor de la lista cerrada.
 */
export function sanitizeSsoLocation(location: string, publicUrl: string): string {
  const url = new URL(location, publicUrl);
  if (url.origin !== new URL(publicUrl).origin) return `${publicUrl}/login?ssoError=failed`;
  const code = url.searchParams.get("error");
  if (code === null) return url.href;
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  url.searchParams.set("ssoError", SSO_ERROR_BY_CODE[code] ?? "failed");
  return url.href;
}

/** La cabecera `Cookie` sin la sesión: el segundo paso no puede comportarse como «ya dentro». */
function withoutSessionCookie(cookie: string): string {
  return cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => {
      const name = part.split("=")[0];
      return part && name !== SESSION_COOKIE && name !== `${SECURE_COOKIE_PREFIX}${SESSION_COOKIE}`;
    })
    .join("; ");
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json();
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Misma petición con OTRO cuerpo: a Better Auth solo le llegan los campos que elige esta puerta. */
function withBody(request: Request, body: Record<string, unknown>, change?: (headers: Headers) => void): Request {
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  change?.(headers);
  return new Request(request.url, { method: "POST", headers, body: JSON.stringify(body) });
}

/**
 * Puerta de `/api/auth/*`: lista blanca de rutas, límites de intentos por IP y cuerpos
 * reconstruidos, ANTES de que la petición llegue a Better Auth. La comprobación de origen
 * (CSRF) y el límite de cuerpo los pone `src/app.ts` delante.
 */
export function createAuthHttpHandler(options: AuthHttpOptions): AuthHttpHandler {
  const consume = options.consume ?? consumeRateLimit;
  const { publicUrl } = options;
  const error = (request: Request, code: string, status: number, headers: Record<string, string> = {}) => {
    const locale = pickLocale({ acceptLanguage: request.headers.get("accept-language"), fallback: options.defaultLocale });
    return Response.json(
      { defined: false, code, status, message: options.translator(locale)(`errors.${code}`) },
      { status, headers: { "Cache-Control": "no-store", ...headers } },
    );
  };
  const redirect = (location: string) => new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });
  const backToLogin = (reason: SsoError) => redirect(`${publicUrl}/login?ssoError=${reason}`);
  /** Las respuestas de autenticación nunca se guardan en cachés intermedias. */
  const noStore = (response: Response) => {
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  };

  async function handleSso(route: string, request: Request, clientIp: string | null, requestId: string, sso: (request: Request) => Promise<Response>): Promise<Response> {
    const isCallback = route.startsWith("GET ");
    const verdict = await consume(`${isCallback ? "sso-callback" : "sso-start"}:${clientKey(clientIp)}`, SSO_RULE, options.now());
    if (!verdict.allowed) {
      return isCallback ? backToLogin("rate_limited") : error(request, "RATE_LIMITED", 429, { "Retry-After": String(verdict.retryAfterSeconds) });
    }
    try {
      if (isCallback) {
        // Es una navegación del usuario: pase lo que pase acaba en una página de la web.
        const response = noStore(await sso(request));
        const location = response.headers.get("location");
        if (!location) {
          logger.error({ requestId, status: response.status }, "la vuelta del proveedor de SSO no ha terminado en una redirección");
          return backToLogin("failed");
        }
        response.headers.set("location", sanitizeSsoLocation(location, publicUrl));
        return response;
      }
      // De la web solo se acepta a dónde volver: ni `idToken`, ni ámbitos, ni parámetros extra.
      const linking = route === "POST /link-social";
      const target = internalUrl((await readJson(request))["callbackURL"], publicUrl);
      const failure = new URL(linking ? "/account/security" : "/login", publicUrl);
      if (!linking && target.pathname !== "/") failure.searchParams.set("redirect", `${target.pathname}${target.search}${target.hash}`);
      const started = await sso(
        withBody(request, {
          provider: SSO_PROVIDER_ID,
          callbackURL: linking ? failure.href : target.href,
          errorCallbackURL: failure.href,
          disableRedirect: true,
        }),
      );
      return noStore(await answered(request, started, requestId));
    } catch (cause) {
      if (cause instanceof SsoUnavailableError) {
        logger.warn({ reason: cause.message }, "el proveedor de SSO no está disponible");
        return isCallback ? backToLogin("unavailable") : error(request, "SSO_UNAVAILABLE", 503);
      }
      if (!isCallback) throw cause;
      logger.error({ requestId, err: cause }, "ha fallado la vuelta del proveedor de SSO");
      return backToLogin("failed");
    }
  }

  /** Un 500 que Better Auth da por respondido: su cuerpo dice qué paso ha fallado y no sale de aquí. */
  async function answered(request: Request, response: Response, requestId: string): Promise<Response> {
    if (response.status !== 500) return response;
    const body: unknown = await response.json().catch(() => null);
    const code = typeof body === "object" && body !== null && "code" in body ? body.code : null;
    logger.error(
      { requestId, path: new URL(request.url).pathname, code: typeof code === "string" && /^[A-Z_]{1,60}$/.test(code) ? code : null },
      "Better Auth ha respondido con un error interno",
    );
    const locale = pickLocale({ acceptLanguage: request.headers.get("accept-language"), fallback: options.defaultLocale });
    return Response.json(
      { defined: false, code: "INTERNAL_SERVER_ERROR", status: 500, message: options.translator(locale)("errors.INTERNAL_SERVER_ERROR", { requestId }) },
      { status: 500 },
    );
  }

  return {
    async handle(request, { clientIp, requestId = "" }) {
      const path = new URL(request.url).pathname.slice(AUTH_BASE_PATH.length);
      const route = `${request.method.toUpperCase()} ${path}`;
      if (options.ssoHandler && SSO_AUTH_ROUTES.includes(route)) return handleSso(route, request, clientIp, requestId, options.ssoHandler);
      if (!EXPOSED_AUTH_ROUTES.includes(route)) return error(request, "NOT_FOUND", 404);

      const limited = async (scope: string, rule: RateLimitRule) => {
        const verdict = await consume(`${scope}:${clientKey(clientIp)}`, rule, options.now());
        return verdict.allowed ? null : error(request, "RATE_LIMITED", 429, { "Retry-After": String(verdict.retryAfterSeconds) });
      };
      if (route === "POST /sign-in/email") {
        // Cuenta TODOS los intentos, acierten o no, y la clave es solo la IP: cambiar el
        // correo, o sus mayúsculas, no abre un contador nuevo (RF-NUC-11).
        const rejected = await limited("sign-in", SIGN_IN_RULE);
        if (rejected) return rejected;
      }
      if (path.startsWith("/two-factor/")) {
        const rejected = await limited("two-factor", TWO_FACTOR_VERIFY_RULE);
        if (rejected) return rejected;
        // Solo el código: sin `trustDevice` (no hay navegadores de confianza) ni `disableSession`.
        const { code } = await readJson(request);
        if (typeof code !== "string" || code.length > 64) return error(request, "VALIDATION_ERROR", 422);
        const response = await options.handler(
          withBody(request, { code }, (headers) => {
            const cookie = withoutSessionCookie(headers.get("cookie") ?? "");
            if (cookie) headers.set("cookie", cookie);
            else headers.delete("cookie");
          }),
        );
        return noStore(await answered(request, response, requestId));
      }
      return noStore(await answered(request, await options.handler(request), requestId));
    },
  };
}

