// API pública de `@/core/cache`: caché de consultas persistida (nivel `cache`) y estado de la
// red para las consultas (05-clientes-y-api.md, apartado 6.1).
export { QueryCachePersistence } from "./cache-provider";
export { connectQueryNetwork, isOnlineState, onBackground, useOnline } from "./network";
export {
  createSqlitePersister,
  QUERY_CACHE_BUSTER,
  QUERY_CACHE_KEY,
  QUERY_CACHE_MAX_AGE_MS,
  QUERY_CACHE_SAVE_THROTTLE_MS,
  restoreQueryCache,
  type ThrottledPersister,
} from "./persister";
