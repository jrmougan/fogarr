import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { ORPCError, type AnyRouter } from "@orpc/server";
import openapi from "@fogarr/api/openapi.json";
import type { ModuleId } from "@fogarr/core/kernel";
import { isWebSession, type ModuleRouter } from "@/core/kernel";
import { InvalidCredentialError } from "@/core/auth";
import { pickLocale } from "@/core/i18n";
import type { HttpDeps, InitialContext, RequestContext } from "./api";
import { coreRouter } from "./core-router";

export type ModuleRouters = Partial<Record<ModuleId, ModuleRouter>>;

/** Registro mínimo que necesita el manejador (el `logger` de `@/core/kernel` lo cumple). */
export interface ErrorLogger {
  error(payload: object, message: string): void;
}

export interface ApiHandleOptions {
  /** Prefijo bajo el que `src/app.ts` monta la API: "/api/v1". */
  prefix: `/${string}`;
  context: RequestContext;
}

/** Lo que `src/app.ts` monta bajo `/api/v1`. Misma forma que `OpenAPIHandler.handle`. */
export interface ApiHandler {
  handle(
    request: Request,
    options: ApiHandleOptions,
  ): Promise<{ matched: true; response: Response } | { matched: false; response: undefined }>;
}

/** ¿Es la sesión web de un administrador activo? Con cabecera `Authorization` no hay sesión web que valga. */
async function isAdminRequest(deps: HttpDeps, { request, responseHeaders, clientIp }: RequestContext): Promise<boolean> {
  if (request.headers.has("authorization")) return false;
  try {
    // Con `responseHeaders`: si la sesión se renueva aquí, su cookie nueva no se pierde.
    const actor = await deps.resolveActor(request, responseHeaders, clientIp);
    return actor !== null && isWebSession(actor) && (await deps.isInstanceAdmin(actor.userId));
  } catch (error) {
    if (error instanceof InvalidCredentialError) return false;
    throw error;
  }
}

/**
 * ÚNICO manejador de la API: el contrato completo (núcleo + módulos) servido por
 * `OpenAPIHandler` de oRPC sobre `Request`/`Response` estándar (05-clientes-y-api.md,
 * apartado 2.3). No conoce Hono: `src/app.ts` lo monta y las pruebas lo usan en memoria.
 *
 * No se activa el plugin de CORS de oRPC: no hay CORS.
 */
export function createApiHandler(deps: HttpDeps, moduleRouters: ModuleRouters, logger: ErrorLogger): ApiHandler {
  const router: AnyRouter = { core: coreRouter, ...moduleRouters };
  const handler = new OpenAPIHandler<InitialContext>(router, {
    interceptors: [
      async ({ context, request, next }) => {
        try {
          return await next();
        } catch (error) {
          // Los errores del contrato (401, 403, 404, 422…) son respuestas normales, no fallos. El de una
          // salida que no cumple su esquema también es un `ORPCError`, pero con este código.
          if (error instanceof ORPCError && error.code !== "INTERNAL_SERVER_ERROR") throw error;
          const requestId = context.requestId ?? "";
          logger.error({ requestId, method: request.method, path: request.url.pathname, err: error }, "error no controlado en la API");
          // La respuesta no lleva nada del error, ni siquiera su mensaje: solo con qué buscarlo.
          const locale = pickLocale({ acceptLanguage: context.request.headers.get("accept-language"), fallback: deps.config.defaultLocale });
          throw new ORPCError("INTERNAL_SERVER_ERROR", { status: 500, message: deps.translator(locale)("errors.INTERNAL_SERVER_ERROR", { requestId }) });
        }
      },
    ],
  });

  return {
    async handle(request, { prefix, context }) {
      // El documento OpenAPI versionado (`packages/api/openapi.json`) es el contrato real con
      // las aplicaciones de tienda: se sirve tal cual, sin regenerarlo en cada petición.
      if (request.method === "GET" && new URL(request.url).pathname === `${prefix}/openapi.json`) {
        return { matched: true, response: Response.json(openapi, { headers: { "Cache-Control": "no-cache" } }) };
      }
      // `/admin` no existe para quien no administra: se decide ANTES de que oRPC lea la petición,
      // así que un cuerpo mal formado tampoco lo delata, y quien monta la API responde lo mismo
      // que a cualquier ruta desconocida. La cadena de guardas lo repite (`meta.admin`).
      const isAdminRoute = new URL(request.url).pathname.startsWith(`${prefix}/admin/`);
      if (isAdminRoute && !(await isAdminRequest(deps, context))) return { matched: false, response: undefined };
      const result = await handler.handle(request, { prefix, context: { ...context, deps } });
      if (result.matched && isAdminRoute) result.response.headers.set("Cache-Control", "private, no-store");
      return result.matched ? { matched: true, response: result.response } : { matched: false, response: undefined };
    },
  };
}
