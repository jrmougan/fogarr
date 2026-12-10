// Clientes tipados de la API para la aplicación, sobre el MISMO contrato que la web
// (`@fogarr/api`). Puro: sin React Native, para que las pruebas de integración lo usen
// desde Node contra un servidor real.
import { clientHeader, createApiClient, createApiQueryUtils, type ApiClient, type ApiQueryUtils } from "@fogarr/api/client";

/** Lo que el cliente con credencial necesita de `@/core/auth` (sin importarlo: evita un ciclo). */
export interface AuthenticatedFetch {
  fetch: (request: Request, init?: RequestInit) => Promise<Response>;
}

/** Lo que la aplicación dice de sí misma en `X-Fogarr-Client`. */
export interface ClientIdentity {
  /** Versión de la aplicación («1.6.0»). */
  version: string;
  /** Número de compilación, si se conoce. */
  build?: string;
  /** `ios` o `android`. */
  os: string;
}

/** `mobile/<versión> (<plataforma>; build <n>; api <revisión>)` (RF-NUC-158). */
export function mobileClientHeader(identity: ClientIdentity): string {
  return clientHeader("mobile", identity.version, { os: identity.os, ...(identity.build ? { build: identity.build } : {}) });
}

export interface MobileClientOptions {
  /** Dirección normalizada del servidor (sin `/api/v1`). */
  serverUrl: string;
  identity: ClientIdentity;
  /** Idioma de la interfaz: el servidor traduce con él los textos que envía. */
  locale?: string;
  fetch?: (request: Request, init?: RequestInit) => Promise<Response>;
}

/**
 * Sin respuesta del servidor (sin red, servidor apagado, DNS, TLS…): `status` 0 y `code`
 * `NETWORK`, que la cola trata como pasajero (RF-NUC-162).
 */
export class NetworkError extends Error {
  readonly code = "NETWORK";
  readonly status = 0;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "Network request failed", { cause });
    this.name = "NetworkError";
  }
}

/**
 * El `fetch` real, con sus fallos de transporte convertidos en `NetworkError`. Hace falta porque
 * cada `fetch` falla a su manera: el de React Native con `TypeError`, el de Node con
 * `TypeError("fetch failed")` y el que instala Expo SDK 58 en `globalThis` (`expo/fetch`) con un
 * `FetchError` que es un `Error` cualquiera («fetch failed: …»), que la cola tomaba por un
 * fallo definitivo. Una petición cancelada (`signal`) se rechaza tal cual.
 */
export function networkFetch(fn: (request: Request, init?: RequestInit) => Promise<Response>): (request: Request, init?: RequestInit) => Promise<Response> {
  return async (request, init) => {
    try {
      return await fn(request, init);
    } catch (error) {
      if (request.signal?.aborted || init?.signal?.aborted) throw error;
      throw new NetworkError(error);
    }
  };
}

/** oRPC siempre llama con un `Request`; el tipo de `fetch` admite además texto y `URL`. */
function asFetch(fn: (request: Request, init?: RequestInit) => Promise<Response>): typeof fetch {
  const adapted = (input: RequestInfo | URL, init?: RequestInit) => fn(input instanceof Request ? input : new Request(input, init), init);
  return adapted as typeof fetch;
}

function headersFor(options: MobileClientOptions): () => Record<string, string> {
  const header = mobileClientHeader(options.identity);
  return () => ({ "X-Fogarr-Client": header, ...(options.locale ? { "Accept-Language": options.locale } : {}) });
}

/** Cliente SIN credencial: `meta` y `devices.token` (canje y renovación). */
export function createPublicApiClient(options: MobileClientOptions): ApiClient {
  return createApiClient({
    baseUrl: `${options.serverUrl}/api/v1`,
    headers: headersFor(options),
    fetch: asFetch(networkFetch(options.fetch ?? ((request, init) => fetch(request, init)))),
  });
}

/** Cliente CON la credencial de dispositivo: `Authorization: Bearer`, renovación y revocación. */
export function createDeviceApiClient(options: Omit<MobileClientOptions, "fetch"> & { auth: AuthenticatedFetch }): ApiClient {
  return createApiClient({ baseUrl: `${options.serverUrl}/api/v1`, headers: headersFor(options), fetch: asFetch(options.auth.fetch) });
}

/** Utilidades de TanStack Query del cliente con credencial, para el `ApiProvider`. */
export function createDeviceApi(options: Omit<MobileClientOptions, "fetch"> & { auth: AuthenticatedFetch }): ApiQueryUtils {
  return createApiQueryUtils(createDeviceApiClient(options));
}
