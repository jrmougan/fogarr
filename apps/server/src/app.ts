// SPDX-License-Identifier: AGPL-3.0-or-later
// ÚNICO fichero que monta rutas y middlewares de Hono (02-arquitectura-modular.md, 2.1).
// `main.ts` sirve esta aplicación con `@hono/node-server`; las pruebas la usan en memoria
// con `app.request(...)`. Toda ruta de negocio es un procedimiento del contrato: este
// fichero solo cambia para montar piezas de infraestructura.
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import type { RuntimeEnv } from "@/core/config";
import { IDEMPOTENT_REPLAYED_HEADER, type ApiHandler, type HealthHandler, type HttpPieces } from "@/core/http";

/** Manejador sobre `Request`/`Response` estándar (Better Auth, transporte web de MCP). */
export interface FetchHandler {
  handle(request: Request, context: { clientIp: string | null; requestId?: string }): Response | Promise<Response>;
}

/**
 * Rutas del contrato que solo usa la web y que crean una cuenta, unen a un hogar o tocan la
 * contraseña: exigen el origen propio en TODA petición, lleve o no cookie, igual que
 * `/api/auth/*`. El resto de `/api/v1` solo lo exige cuando hay cookie (la aplicación y las
 * claves de API no la llevan).
 */
export const WEB_ONLY_API_ROUTES: readonly string[] = [
  // El asistente crea la cuenta administradora: otra web no puede completarlo desde un navegador de la red.
  "/api/v1/setup",
  "/api/v1/setup/code",
  "/api/v1/register",
  "/api/v1/invites/preview",
  "/api/v1/invites/claim",
  "/api/v1/me/password",
  "/api/v1/password-reset",
  // Crear un código de emparejamiento es lo que `/pair` y `/account/devices` hacen con la
  // sesión: nunca desde otra web. El canje (`/api/v1/devices/token`) NO va aquí: lo hace la
  // aplicación, que no es un navegador y no envía `Origin`.
  "/api/v1/devices/pairings",
  // Crear una clave de API devuelve un secreto: solo desde la propia web, con la sesión.
  "/api/v1/me/api-keys",
  // Segundo factor y SSO: devuelven secretos o cambian cómo se entra.
  "/api/v1/me/two-factor",
  "/api/v1/me/two-factor/*",
  "/api/v1/me/sso/*",
];

/** Un inicio de sesión son unos cientos de bytes: nada bajo `/api/auth` necesita más. */
const AUTH_MAX_BODY_BYTES = 16 * 1024;

export interface AppDeps {
  env: RuntimeEnv;
  apiHandler: ApiHandler;
  health: HealthHandler;
  http: HttpPieces;
  /**
   * Puerta de Better Auth (`createAuthHttpHandler` de `@/core/auth`): lista blanca de rutas y
   * límite de intentos. Sin ella (pruebas sin base de datos), `/api/auth/*` responde 404.
   */
  auth?: FetchHandler | undefined;
  /** Servidor MCP (`createMcpHandler` de `@/core/mcp`). Sin él (pruebas sin base de datos), `/api/mcp` responde 404. */
  mcp?: FetchHandler | undefined;
}

export function createApp({ env, auth, apiHandler, mcp, health, http }: AppDeps) {
  const app = new Hono();

  // 1. Transversales: identificador de petición, registro y cabeceras de seguridad
  //    (03-tenancy-y-seguridad.md, apartado 5.1), en TODAS las respuestas.
  app.onError(http.unexpectedError);
  app.use(requestId());
  app.use(http.logger);
  app.use(secureHeaders(http.securityHeaders));
  app.use("/api/*", http.apiRevision);

  // 2. Salud: sin autenticación, sin tocar el contrato.
  //    Las respuestas estándar se devuelven con `c.newResponse` para que conserven las
  //    cabeceras ya preparadas por los middlewares (p. ej. `X-Request-Id`).
  app.get("/api/health", async (c) => {
    const response = await health();
    return c.newResponse(response.body, response);
  });

  // 3. Better Auth: recibe la Request estándar tal cual, detrás de un límite de cuerpo
  //    pequeño y de la comprobación de origen (CSRF) de toda mutación.
  if (auth) {
    app.use("/api/auth/*", bodyLimit({ maxSize: AUTH_MAX_BODY_BYTES, onError: http.payloadTooLarge }));
    app.use("/api/auth/*", http.authCsrfGuard);
    app.all("/api/auth/*", async (c) => {
      const response = await auth.handle(c.req.raw, { clientIp: http.clientIp(c), requestId: c.get("requestId") });
      return c.newResponse(response.body, response);
    });
  }

  // 4. API REST: el contrato oRPC completo, servido por OpenAPIHandler (adaptador fetch).
  //    Ningún middleware anterior lee el cuerpo de la petición: oRPC lo lee una sola vez.
  app.use("/api/v1/*", bodyLimit({ maxSize: env.maxRequestBytes, onError: http.payloadTooLarge }));
  app.use("/api/v1/*", http.csrfGuard);
  for (const path of WEB_ONLY_API_ROUTES) app.use(path, http.authCsrfGuard);
  // Las respuestas de las claves de API (la de creación lleva la clave en claro) y las del
  // segundo factor (el secreto y los códigos de recuperación) no se guardan
  // en ninguna caché, tampoco las de error (docs/spec/01-nucleo.md, RF-NUC-140).
  for (const path of ["/api/v1/me/api-keys", "/api/v1/me/api-keys/*", "/api/v1/me/security", "/api/v1/me/two-factor", "/api/v1/me/two-factor/*", "/api/v1/me/sso/*"]) {
    app.use(path, async (c, next) => {
      await next();
      c.res.headers.set("Cache-Control", "private, no-store");
    });
  }
  app.use("/api/v1/*", async (c, next) => {
    // Cabeceras que la API pide añadir a la respuesta: las `Set-Cookie` de la sesión, la
    // marca de un reenvío idempotente (`Idempotent-Replayed`) y `Retry-After` de un 429.
    const responseHeaders = new Headers();
    const { matched, response } = await apiHandler.handle(c.req.raw, {
      prefix: "/api/v1",
      context: { request: c.req.raw, clientIp: http.clientIp(c), requestId: c.get("requestId"), responseHeaders }, // el actor se resuelve dentro, en la cadena de guardas
    });
    if (matched) {
      const result = c.newResponse(response.body, response);
      for (const cookie of responseHeaders.getSetCookie()) result.headers.append("set-cookie", cookie);
      const replayed = responseHeaders.get(IDEMPOTENT_REPLAYED_HEADER);
      if (replayed !== null) result.headers.set(IDEMPOTENT_REPLAYED_HEADER, replayed);
      const retryAfter = responseHeaders.get("Retry-After");
      if (retryAfter !== null) result.headers.set("Retry-After", retryAfter);
      return result;
    }
    await next();
  });

  // 5. MCP: transporte web estándar del SDK. Sin CSRF: ignora la cookie y solo admite claves
  //    de API; comprueba él mismo el origen y la credencial ANTES de leer el cuerpo, que también
  //    acota él (`bodyLimit` lo leería entero, sin saber de quién es, si no trae su tamaño).
  if (mcp) {
    app.all("/api/mcp", async (c) => {
      const response = await mcp.handle(c.req.raw, { clientIp: http.clientIp(c), requestId: c.get("requestId") });
      return c.newResponse(response.body, response);
    });
  }

  // 6. Nada bajo /api cae nunca en la web: 404 con el formato de error de la API.
  app.all("/api/*", http.apiNotFound);

  // 7. Web: estáticos compilados por Vite y respaldo de SPA. El servidor NO comprueba
  //    sesión para servirlos: la carcasa no contiene datos; la protección está en la API.
  //    La caché se fija con un middleware delante de `serveStatic` y no con su `onFound`:
  //    en @hono/node-server 2.x `onFound` se llama con la respuesta ya creada y las
  //    cabeceras que añade no llegan al cliente (lo cubre `app.test.ts`).
  if (env.webDir) {
    app.use("/assets/*", http.cacheImmutable, serveStatic({ root: env.webDir, precompressed: true }));
    // Un fragmento con hash que ya no existe (pestaña abierta tras actualizar) es un 404,
    // no la carcasa (02-arquitectura-modular.md, 2.1, «Respaldo de SPA»). TODO(web): que la
    // web recargue la página al fallar la carga de un fragmento (`vite:preloadError`).
    app.all("/assets/*", (c) => c.notFound());
    app.use("*", http.cacheNever, serveStatic({ root: env.webDir }));
    app.get("*", serveStatic({ root: env.webDir, path: "index.html" }));
  }
  return app;
}
