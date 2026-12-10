import { useMemo, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiProvider } from "@fogarr/core/client";
import { ConnectionProvider, useConnection } from "@/core/auth";
import { connectQueryNetwork, QUERY_CACHE_MAX_AGE_MS, QueryCachePersistence } from "@/core/cache";
import { ModulesProvider, outboxPurposes, outboxSentHandler, useMobileRegistry, type MobileRegistry } from "@/core/household";
import { I18nProvider, type ModuleMessages } from "@/core/i18n";
import { OutboxProvider } from "@/core/outbox";
import { PushProvider } from "@/core/push";

const NO_API = {};

function ApiLayer({ children }: { children: ReactNode }) {
  const { api, storage } = useConnection();
  const registry = useMobileRegistry();
  const onSent = useMemo(() => outboxSentHandler(registry), [registry]);
  const purposes = useMemo(() => outboxPurposes(registry), [registry]);
  // Sin emparejar no hay cliente con credencial: las pantallas de `(app)` lo exigen antes.
  const content = (
    <ApiProvider utils={api ?? NO_API} client="app">
      <PushProvider>
        <OutboxProvider purposes={purposes} {...(onSent ? { onSent } : {})}>{children}</OutboxProvider>
      </PushProvider>
    </ApiProvider>
  );
  // Con un servidor emparejado, lo leído se guarda en su base local (nivel `cache`).
  return <QueryCachePersistence table={storage?.db.queryCache ?? null}>{content}</QueryCachePersistence>;
}

/**
 * Proveedores de la aplicación: consultas, i18n, conexión (credencial de dispositivo), API y
 * registro de módulos; dentro de la API, los avisos push (`@/core/push`) y la cola de escrituras
 * (`@/core/outbox`). La conexión va DENTRO de las consultas: al desvincular o al recibir
 * `DEVICE_REVOKED` vacía la caché. La caché se guarda en la base local del servidor emparejado
 * (`@/core/cache`) y vive tanto como ella (7 días como mucho), así que las consultas no se
 * olvidan antes (`gcTime`). Sin conexión, las consultas esperan (`onlineManager`) en lugar de
 * fallar.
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
  const [queryClient] = useState(() => {
    connectQueryNetwork();
    return new QueryClient({
        defaultOptions: {
          queries: {
            gcTime: QUERY_CACHE_MAX_AGE_MS,
            // Un 401/403/404/426 no mejora reintentando; un fallo de red, una vez.
            retry: (count, error) => {
              const status = typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 0;
              return status === 0 || status >= 500 ? count < 1 : false;
            },
          },
        },
      });
  });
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
