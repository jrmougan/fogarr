import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { createTanstackQueryUtils, type RouterUtils } from "@orpc/tanstack-query";
import { contract, type Contract } from "./contract";
import { API_REVISION } from "./revision";

/** Cliente tipado del contrato completo: peticiones HTTP REST normales, sin código generado. */
export type ApiClient = ContractRouterClient<Contract>;
export type ApiQueryUtils = RouterUtils<ApiClient>;

export interface ApiClientOptions {
  /** "https://casa.ejemplo.org/api/v1" o "/api/v1". */
  baseUrl: string;
  fetch?: typeof fetch;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
}

/** Valor de la cabecera `X-Fogarr-Client`: `web/<versión>` o `mobile/<versión> (<so>; build <n>; api <rev>)`. */
export function clientHeader(kind: "web" | "mobile", version: string, detail?: { os: string; build?: string }): string {
  if (kind === "web" || !detail) return `${kind}/${version}`;
  const build = detail.build ? `build ${detail.build}; ` : "";
  return `${kind}/${version} (${detail.os}; ${build}api ${API_REVISION})`;
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const customFetch = options.fetch;
  const link = new OpenAPILink(contract, {
    url: options.baseUrl,
    headers: async () => (options.headers ? await options.headers() : {}),
    ...(customFetch ? { fetch: (request: Request, init: RequestInit) => customFetch(request, init) } : {}),
  });
  return createORPCClient(link);
}

/** Claves y opciones de consulta de TanStack Query derivadas del contrato. */
export function createApiQueryUtils(client: ApiClient): ApiQueryUtils {
  return createTanstackQueryUtils(client);
}
