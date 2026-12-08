import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { kv, type KeyValueStore } from "@/core/db";

const SERVER_URL_KEY = "connection.serverUrl";

export interface Connection {
  /** Dirección normalizada del servidor, o `null` si aún no se ha conectado. */
  serverUrl: string | null;
  connect(url: string): void;
  /** Olvida el servidor. TODO(mobile/auth): borrar también réplica, cola y credenciales. */
  disconnect(): void;
}

const ConnectionContext = createContext<Connection | null>(null);

/**
 * Estado de conexión con el servidor. v1 admite un servidor por instalación.
 *
 * TODO(mobile/auth): EMPAREJAMIENTO PENDIENTE (05-clientes-y-api.md, apartado 4): flujo
 * PKCE desde el móvil y QR desde la web, credencial de dispositivo `fgd_a_…`/`fgd_r_…`
 * en `expo-secure-store` y renovación serializada. Hoy solo se guarda la dirección.
 */
export function ConnectionProvider({ children, store = kv }: { children: ReactNode; store?: KeyValueStore }) {
  const [serverUrl, setServerUrl] = useState<string | null>(() => store.get(SERVER_URL_KEY));
  const connect = useCallback(
    (url: string) => {
      store.set(SERVER_URL_KEY, url);
      setServerUrl(url);
    },
    [store],
  );
  const disconnect = useCallback(() => {
    store.remove(SERVER_URL_KEY);
    setServerUrl(null);
  }, [store]);
  const value = useMemo(() => ({ serverUrl, connect, disconnect }), [serverUrl, connect, disconnect]);
  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

export function useConnection(): Connection {
  const value = useContext(ConnectionContext);
  if (!value) throw new Error("useConnection: falta <ConnectionProvider>");
  return value;
}
