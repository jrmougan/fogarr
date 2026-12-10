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
    ...(options.fetch ? { fetch: asFetch(options.fetch) } : {}),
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
