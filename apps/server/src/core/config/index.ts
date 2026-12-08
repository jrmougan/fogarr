// API pública de `@/core/config`.
export {
  EnvError,
  envSchema,
  expandFileVariables,
  FILE_VARIABLES,
  getDatabaseUrl,
  getEnv,
  getPublicConfig,
  loadEnv,
  publicConfigOf,
  toRuntimeEnv,
  type Env,
  type PublicConfig,
  type RuntimeEnv,
} from "./env";
export { getServerMeta } from "./meta";
export { SERVER_VERSION } from "./version";
