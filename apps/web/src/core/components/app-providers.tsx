import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ApiQueryUtils } from "@fogarr/api/client";
import { ApiProvider } from "@fogarr/core/client";
import { I18nProvider } from "@/core/i18n";

/** Proveedores de la web: i18n, TanStack Query y el cliente de la API para los hooks compartidos. */
export function AppProviders({
  queryClient,
  api,
  children,
}: {
  queryClient: QueryClient;
  api: ApiQueryUtils;
  children: ReactNode;
}) {
  return (
    <I18nProvider>
      <QueryClientProvider client={queryClient}>
        <ApiProvider utils={api as unknown as Record<string, unknown>} client="web">
          {children}
        </ApiProvider>
      </QueryClientProvider>
    </I18nProvider>
  );
}
