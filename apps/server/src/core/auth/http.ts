import type { Locale } from "@fogarr/core/i18n";
import { pickLocale, type TranslatorFactory } from "@/core/i18n";
import { clientKey, consumeRateLimit, SIGN_IN_RULE, type RateLimitRule, type RateLimitVerdict } from "@/core/rate-limit";

/**
 * Rutas de Better Auth que la web usa HOY. Todo lo demás bajo `/api/auth/*` responde 404
 * aunque Better Auth lo tenga. El registro, el perfil y el cambio y el restablecimiento de
 * contraseña NO se abren aquí: van por el contrato propio (`@/core/users`). Verificación de
 * correo, OAuth y gestión de sesiones entrarán con sus cambios.
 */
export const EXPOSED_AUTH_ROUTES: readonly string[] = ["POST /sign-in/email", "POST /sign-out"];

export const AUTH_BASE_PATH = "/api/auth";

export interface AuthHttpOptions {
  /** `auth.handler` de Better Auth. */
  handler(request: Request): Promise<Response>;
  translator: TranslatorFactory;
  defaultLocale: Locale;
  now(): Date;
  /** Por defecto, el límite persistente de `@/core/rate-limit`. */
  consume?: (key: string, rule: RateLimitRule, now: Date) => Promise<RateLimitVerdict>;
}

export interface AuthHttpHandler {
  handle(request: Request, context: { clientIp: string | null }): Promise<Response>;
}

/**
 * Puerta de `/api/auth/*`: lista blanca de rutas y límite de intentos de inicio de sesión
 * por IP, ANTES de que la petición llegue a Better Auth. La comprobación de origen (CSRF) y
 * el límite de cuerpo los pone `src/app.ts` delante.
 */
export function createAuthHttpHandler(options: AuthHttpOptions): AuthHttpHandler {
  const consume = options.consume ?? consumeRateLimit;
  const error = (request: Request, code: string, status: number, headers: Record<string, string> = {}) => {
    const locale = pickLocale({ acceptLanguage: request.headers.get("accept-language"), fallback: options.defaultLocale });
    return Response.json({ defined: false, code, status, message: options.translator(locale)(`errors.${code}`) }, { status, headers });
  };

  return {
    async handle(request, { clientIp }) {
      const path = new URL(request.url).pathname.slice(AUTH_BASE_PATH.length);
      const route = `${request.method.toUpperCase()} ${path}`;
      if (!EXPOSED_AUTH_ROUTES.includes(route)) return error(request, "NOT_FOUND", 404);

      if (route === "POST /sign-in/email") {
        // Cuenta TODOS los intentos, acierten o no, y la clave es solo la IP: cambiar el
        // correo, o sus mayúsculas, no abre un contador nuevo (RF-NUC-11).
        const verdict = await consume(`sign-in:${clientKey(clientIp)}`, SIGN_IN_RULE, options.now());
        if (!verdict.allowed) {
          return error(request, "RATE_LIMITED", 429, { "Retry-After": String(verdict.retryAfterSeconds) });
        }
      }
      const response = await options.handler(request);
      // Las respuestas de autenticación nunca se guardan en cachés intermedias.
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      return new Response(response.body, { status: response.status, headers });
    },
  };
}
