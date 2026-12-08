import { useMemo, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiProvider } from "@fogarr/core/client";
import { createMobileApi } from "@/core/api";
import { ConnectionProvider, useConnection } from "@/core/auth";
import { ModulesProvider, type MobileRegistry } from "@/core/household";
import { I18nProvider, type ModuleMessages } from "@/core/i18n";

function ApiLayer({ children }: { children: ReactNode }) {
  const { serverUrl } = useConnection();
  // Sin servidor no hay cliente: las pantallas de `(app)` exigen conexión antes de usarlo.
  const utils = useMemo(() => (serverUrl ? createMobileApi(serverUrl) : {}), [serverUrl]);
  return (
    <ApiProvider utils={utils} client="app">
      {children}
    </ApiProvider>
  );
}

/**
 * Proveedores de la aplicación: conexión, API, consultas, i18n y registro de módulos.
 * TODO(mobile): persistencia de la caché de consultas (lectura sin conexión, nivel `cache`).
 */
export function AppProviders({
  children,
  registry,
  moduleMessages,
}: {
  children: ReactNode;
  registry: MobileRegistry;
  moduleMessages: ModuleMessages;
}) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1 } } }));
  return (
    <ConnectionProvider>
      <QueryClientProvider client={queryClient}>
        <I18nProvider moduleMessages={moduleMessages}>
          <ModulesProvider registry={registry}>
            <ApiLayer>{children}</ApiLayer>
          </ModulesProvider>
        </I18nProvider>
      </QueryClientProvider>
    </ConnectionProvider>
  );
}
