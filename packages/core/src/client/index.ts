// API pública de `@fogarr/core/client`: hooks y funciones sin interfaz, comunes a web y aplicación.
export { ApiProvider, useApiContext, type ApiContextValue, type ApiProviderProps } from "./api-provider";
export { useApiSlice, useCoreApi, type ApiSlice } from "./use-api-slice";
export { useServerMeta } from "./use-server-meta";
export { procedureSince, serverSupports, useServerSupports } from "./use-server-supports";
export { useCan, useHousehold, useHouseholdModules } from "./use-households";
