import { createContext, createElement, useContext, type ReactNode } from "react";

/**
 * Contexto del cliente de la API. Cada aplicación lo provee con las utilidades de consulta
 * creadas por `createApiQueryUtils()` de `@fogarr/api` (la web, con la cookie de sesión;
 * la aplicación, con la credencial de dispositivo). Los hooks compartidos NO crean
 * clientes: los obtienen de aquí, y por eso el mismo hook funciona en web y en aplicación.
 *
 * `@fogarr/core` no puede importar `@fogarr/api` (que compone los módulos), así que el
 * valor se guarda sin tipo y cada paquete obtiene su rebanada tipada con `useApiSlice`.
 */
export interface ApiContextValue {
  /** Utilidades de TanStack Query del contrato completo, indexadas por propietario. */
  utils: Record<string, unknown>;
  /** Tipo de cliente, para ocultar lo que no aplica. */
  client: "web" | "app";
}

const ApiContext = createContext<ApiContextValue | null>(null);

export interface ApiProviderProps extends ApiContextValue {
  children: ReactNode;
}

// Sin JSX a propósito: `client/` exporta hooks y funciones, nunca interfaz.
export function ApiProvider({ children, utils, client }: ApiProviderProps) {
  return createElement(ApiContext.Provider, { value: { utils, client } }, children);
}

export function useApiContext(): ApiContextValue {
  const value = useContext(ApiContext);
  if (!value) throw new Error("useApiContext: falta <ApiProvider> en el árbol");
  return value;
}
