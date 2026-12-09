// API pública de `@/core/config`.
export {
  deriveSecret,
  EnvError,
  envSchema,
  expandFileVariables,
  FILE_VARIABLES,
  getDatabaseUrl,
  getEnv,
  getPublicConfig,
  insecureUrlWarning,
  isCronExpression,
  loadEnv,
  publicConfigOf,
  toAuthEnv,
  toRuntimeEnv,
  type AuthEnv,
  type Env,
  type PublicConfig,
  type RuntimeEnv,
} from "./env";
export { getServerMeta } from "./meta";
export { compareVersions, SERVER_VERSION } from "./version";
