// Cliente de la API de la web: el cliente oRPC compartido (`@fogarr/api/client`) contra el
// MISMO origen que sirve la página, con la cookie de sesión que el navegador adjunta solo.
// Es el único sitio de la web que crea clientes; los hooks compartidos lo reciben por
// `<ApiProvider>` (05-clientes-y-api.md, apartado 2.4).
import { QueryClient } from "@tanstack/react-query";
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

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: true },
  },
});

export type { ApiQueryUtils };
