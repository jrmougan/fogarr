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
import type { ApiHandler, HealthHandler, HttpPieces } from "@/core/http";

/** Manejador sobre `Request`/`Response` estándar (Better Auth, transporte web de MCP). */
export interface FetchHandler {
  handle(request: Request): Response | Promise<Response>;
}

export interface AppDeps {
  env: RuntimeEnv;
  apiHandler: ApiHandler;
  health: HealthHandler;
  http: HttpPieces;
  /** Better Auth (`auth.handler`). TODO(core/auth): hasta que exista, `/api/auth/*` responde 404. */
  auth?: { handler(request: Request): Response | Promise<Response> } | undefined;
  /** Servidor MCP. TODO(core/mcp): hasta que exista, `/api/mcp` responde 404. */
  mcp?: FetchHandler | undefined;
}

export function createApp({ env, auth, apiHandler, mcp, health, http }: AppDeps) {
  const app = new Hono();

  // 1. Transversales: identificador de petición, registro y cabeceras de seguridad
  //    (03-tenancy-y-seguridad.md, apartado 5.1), en TODAS las respuestas.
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

  // 3. Better Auth: recibe la Request estándar tal cual.
  if (auth) {
    app.all("/api/auth/*", async (c) => {
      const response = await auth.handler(c.req.raw);
      return c.newResponse(response.body, response);
    });
  }

  // 4. API REST: el contrato oRPC completo, servido por OpenAPIHandler (adaptador fetch).
  //    Ningún middleware anterior lee el cuerpo de la petición: oRPC lo lee una sola vez.
  app.use("/api/v1/*", bodyLimit({ maxSize: env.maxRequestBytes, onError: http.payloadTooLarge }));
  app.use("/api/v1/*", http.csrfGuard);
  app.use("/api/v1/*", async (c, next) => {
    const { matched, response } = await apiHandler.handle(c.req.raw, {
      prefix: "/api/v1",
      context: { request: c.req.raw, clientIp: http.clientIp(c) }, // el actor se resuelve dentro, en la cadena de guardas
    });
    if (matched) return c.newResponse(response.body, response);
    await next();
  });

  // 5. MCP: transporte web estándar del SDK.
  if (mcp) {
    app.all("/api/mcp", async (c) => {
      const response = await mcp.handle(c.req.raw);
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
