import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { createTanstackQueryUtils, type RouterUtils } from "@orpc/tanstack-query";
import { contract, type Contract } from "./contract";
import { API_REVISION } from "./revision";

/**
 * Contexto de UNA llamada del cliente tipado (`client.x.y(input, { context })`): lo que no es
 * entrada del procedimiento pero viaja con la petición. Todo es opcional, así que las
 * llamadas sin contexto no cambian.
 */
export interface ApiCallContext {
  /**
   * Cabecera `Idempotency-Key` de ESTA llamada (RF-NUC-160). Solo la atienden los
   * procedimientos `offline: true`; en los demás el servidor la ignora. Texto imprimible sin
   * espacios, de 1 a 128 caracteres: quien llama la genera (aleatoria) y la conserva para los
   * reintentos de la misma escritura.
   */
  idempotencyKey?: string;
}

/** Cliente tipado del contrato completo: peticiones HTTP REST normales, sin código generado. */
export type ApiClient = ContractRouterClient<Contract, ApiCallContext>;
export type ApiQueryUtils = RouterUtils<ApiClient>;

/** Cabecera de petición de la idempotencia (05-clientes-y-api.md, apartado 6.4). */
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
/** Cabecera de respuesta: es la respuesta guardada de un envío anterior con la misma clave. */
export const IDEMPOTENT_REPLAYED_HEADER = "Idempotent-Replayed";

export interface ApiClientOptions {
  /** "https://casa.ejemplo.org/api/v1" o "/api/v1". */
  baseUrl: string;
  fetch?: typeof fetch;
  /** Cabeceras de TODAS las llamadas (identificación del cliente, idioma). */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
}

/** Valor de la cabecera `X-Fogarr-Client`: `web/<versión>` o `mobile/<versión> (<so>; build <n>; api <rev>)`. */
export function clientHeader(kind: "web" | "mobile", version: string, detail?: { os: string; build?: string }): string {
  if (kind === "web" || !detail) return `${kind}/${version}`;
  const build = detail.build ? `build ${detail.build}; ` : "";
  return `${kind}/${version} (${detail.os}; ${build}api ${API_REVISION})`;
}

/** Cabeceras que el contexto de una llamada añade a las comunes. */
export function callContextHeaders(context: ApiCallContext | undefined): Record<string, string> {
  return context?.idempotencyKey ? { [IDEMPOTENCY_KEY_HEADER]: context.idempotencyKey } : {};
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const customFetch = options.fetch;
  const link = new OpenAPILink<ApiCallContext>(contract, {
    url: options.baseUrl,
    headers: async ({ context }) => ({ ...(options.headers ? await options.headers() : {}), ...callContextHeaders(context) }),
    ...(customFetch ? { fetch: (request: Request, init: RequestInit) => customFetch(request, init) } : {}),
  });
  return createORPCClient(link);
}

/** Claves y opciones de consulta de TanStack Query derivadas del contrato. */
export function createApiQueryUtils(client: ApiClient): ApiQueryUtils {
  return createTanstackQueryUtils(client);
}

/** Metadatos de un procedimiento del contrato por su nombre («core.attachments.upload»), o `null`. */
function procedureMeta(path: string): { offline?: boolean } | null {
  let node: unknown = contract;
  for (const segment of path.split(".")) {
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, segment)) return null;
    node = (node as Record<string, unknown>)[segment];
  }
  if (typeof node !== "object" || node === null || !("~orpc" in node)) return null;
  const definition = (node as { "~orpc": { meta?: { offline?: boolean } } })["~orpc"];
  return definition.meta ?? {};
}

/**
 * ¿Se puede encolar sin conexión? Solo los procedimientos marcados `offline: true` en el
 * contrato (05-clientes-y-api.md, apartado 6.4): la cola de escrituras de la aplicación
 * rechaza cualquier otro.
 */
export function isOfflineProcedure(path: string): boolean {
  return procedureMeta(path)?.offline === true;
}
