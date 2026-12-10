import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiProvider } from "@fogarr/core/client";
import { ConnectionProvider, useConnection } from "@/core/auth";
import { ModulesProvider, type MobileRegistry } from "@/core/household";
import { I18nProvider, type ModuleMessages } from "@/core/i18n";
import { OutboxProvider } from "@/core/outbox";
import { PushProvider } from "@/core/push";

const NO_API = {};

function ApiLayer({ children }: { children: ReactNode }) {
  const { api } = useConnection();
  // Sin emparejar no hay cliente con credencial: las pantallas de `(app)` lo exigen antes.
  return (
    <ApiProvider utils={api ?? NO_API} client="app">
      <PushProvider>
        <OutboxProvider>{children}</OutboxProvider>
      </PushProvider>
    </ApiProvider>
  );
}

/**
 * Proveedores de la aplicación: consultas, i18n, conexión (credencial de dispositivo), API y
 * registro de módulos; dentro de la API, los avisos push (`@/core/push`) y la cola de escrituras
 * (`@/core/outbox`). La conexión va DENTRO de las consultas: al desvincular o al recibir
 * `DEVICE_REVOKED` vacía la caché.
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
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Un 401/403/404/426 no mejora reintentando; un fallo de red, una vez.
            retry: (count, error) => {
              const status = typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 0;
              return status === 0 || status >= 500 ? count < 1 : false;
            },
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider moduleMessages={moduleMessages}>
        <ConnectionProvider>
          <ModulesProvider registry={registry}>
            <ApiLayer>{children}</ApiLayer>
          </ModulesProvider>
        </ConnectionProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}
