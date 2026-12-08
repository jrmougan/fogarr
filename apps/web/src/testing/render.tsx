import { QueryClient } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";
import { createApiClient, createApiQueryUtils } from "@fogarr/api/client";
import type { Locale } from "@fogarr/core/i18n";
import { AppProviders } from "@/core/components";
import { ensureMessages, initMessages } from "@/core/i18n";
import { webRegistry } from "@/modules/registry";

export interface RenderOptions {
  locale?: Locale;
  /** Doble de `fetch` para la API: recibe la petición y devuelve la respuesta. */
  fetch?: (request: Request) => Response | Promise<Response>;
}

/**
 * Pinta un componente con los proveedores reales de la web (i18n con los mensajes de
 * verdad, TanStack Query y el cliente oRPC compartido) y un `fetch` de prueba: sin red.
 */
export async function renderWithApp(ui: ReactElement, options: RenderOptions = {}): Promise<RenderResult> {
  await initMessages(options.locale ?? "es");
  await ensureMessages(webRegistry.manifests.map((manifest) => manifest.messages));
  const handler = options.fetch ?? (() => new Response(null, { status: 503 }));
  const client = createApiClient({
    baseUrl: "http://fogarr.test/api/v1",
    fetch: async (input, init) => handler(input instanceof Request ? input : new Request(input, init)),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <AppProviders queryClient={queryClient} api={createApiQueryUtils(client)}>
      {ui}
    </AppProviders>,
  );
}
