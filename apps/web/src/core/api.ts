// Cliente de la API de la web: el cliente oRPC compartido (`@fogarr/api/client`) contra el
// MISMO origen que sirve la página, con la cookie de sesión que el navegador adjunta solo.
// Es el único sitio de la web que crea clientes; los hooks compartidos lo reciben por
// `<ApiProvider>` (05-clientes-y-api.md, apartado 2.4).
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { clientHeader, createApiClient, createApiQueryUtils, type ApiQueryUtils } from "@fogarr/api/client";
import { getLocale } from "./i18n/locale";

export const WEB_VERSION: string = import.meta.env.VITE_FOGARR_VERSION;

export const apiClient = createApiClient({
  // Con el servidor (producción) y con el proxy de Vite (desarrollo) la API cuelga del
  // mismo origen: no hay CORS ni dirección de servidor que configurar.
  baseUrl: `${window.location.origin}/api/v1`,
  headers: () => ({
    "Accept-Language": getLocale(),
    "X-Fogarr-Client": clientHeader("web", WEB_VERSION),
  }),
});

/** Claves y opciones de TanStack Query derivadas del contrato. */
export const api: ApiQueryUtils = createApiQueryUtils(apiClient);

/** Estado HTTP de un error de la API (`ORPCError.status`), o `null` si no es uno (p. ej. sin red). */
export function errorStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

/** Código de error de la API (`UNAUTHORIZED`, `SETUP_ALREADY_DONE`…), o `null`. */
export function errorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

/** ¿Ha respondido alguien, pero con un fallo suyo (5xx)? Sin respuesta no hay estado. */
export function isServerFailure(error: unknown): boolean {
  return (errorStatus(error) ?? 0) >= 500;
}

/** Un 5xx que no ha escrito fogarr, sino un proxy delante (502, 504…): el cliente deja su respuesta en `data`. */
function isForeignFailure(error: unknown): boolean {
  const data = (error as { data?: unknown } | null)?.data;
  return isServerFailure(error) && typeof data === "object" && data !== null && "headers" in data && "body" in data;
}

/**
 * Texto de un error de la API para enseñarlo tal cual: el servidor lo manda ya en el idioma
 * del usuario (`Accept-Language`). `null` si no es un error de la API (sin red, respuesta rota,
 * un proxy que responde por él).
 */
export function errorText(error: unknown): string | null {
  if (errorStatus(error) === null || isForeignFailure(error)) return null;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message.length > 0 ? message : null;
}

/** Minutos que pide esperar un 429 (`data.retryAfterSeconds`), o `null` si el error es otro o no lo dice. */
export function retryAfterMinutes(error: unknown): number | null {
  if (errorStatus(error) !== 429) return null;
  const seconds = (error as { data?: { retryAfterSeconds?: unknown } | null }).data?.retryAfterSeconds;
  return typeof seconds === "number" ? Math.max(1, Math.ceil(seconds / 60)) : null;
}

/**
 * Qué decir de un fallo cualquiera: el texto del servidor si lo hay; si no, distingue «el servidor ha
 * fallado» (ha respondido un 5xx) de «no hay conexión» (no ha respondido nadie).
 */
export function failureText(error: unknown, t: (key: "core.server.failed" | "core.server.unreachable") => string): string {
  return errorText(error) ?? t(isServerFailure(error) ? "core.server.failed" : "core.server.unreachable");
}

/**
 * El aviso de que fogarr está abierto en otra dirección que la suya (`WRONG_ADDRESS`), con la buena;
 * `null` si el error es otro. Para las páginas que traducen ellas sus errores: les puede pasar a todas.
 */
export function wrongAddressText(error: unknown): string | null {
  return errorCode(error) === "WRONG_ADDRESS" ? errorText(error) : null;
}

/**
 * Dirección (del mismo origen) de una ruta de descarga del contrato, para el `href` de un
 * enlace: el navegador manda la cookie de sesión. No es un `fetch`.
 */
export function apiUrl(path: string): string {
  return `/api/v1${path}`;
}

/** Marca (`meta`) de la consulta que comprueba si hay sesión: su 401 no es una sesión perdida. */
export const SESSION_PROBE = "sessionProbe";

let unauthorizedHandler: (() => void) | null = null;

/**
 * Qué hacer cuando la API responde 401 (sesión caducada, cerrada o revocada): lo registra
 * `src/router.ts`, que es quien puede navegar a `/login`.
 */
export function onUnauthorized(handler: () => void): void {
  unauthorizedHandler = handler;
}

function notifyUnauthorized(error: unknown): void {
  if (errorStatus(error) === 401) unauthorizedHandler?.();
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    // La consulta de la sesión (`loadSession`) espera el 401: es su forma de decir «sin sesión».
    onError: (error, query) => {
      if (query.meta?.[SESSION_PROBE] !== true) notifyUnauthorized(error);
    },
  }),
  mutationCache: new MutationCache({ onError: notifyUnauthorized }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Un 4xx no mejora por repetirlo: solo se reintentan los fallos de red y los 5xx.
      retry: (failures, error) => {
        const status = errorStatus(error);
        return failures < 1 && (status === null || status >= 500);
      },
      refetchOnWindowFocus: true,
    },
  },
});

export type { ApiQueryUtils };
