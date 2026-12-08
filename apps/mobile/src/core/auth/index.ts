// API pública de `@/core/auth`: conexión con el servidor. Emparejamiento y tokens: TODO.
export { ConnectionProvider, useConnection, type Connection } from "./connection";
export { isLocalHost, normalizeServerUrl, type ServerUrlResult } from "./server-url";
