// API pública de `@/core/api-keys`: claves de API personales (`fgr_…`) para scripts y, desde
// v1, MCP (docs/spec/01-nucleo.md, RF-NUC-140; 03-tenancy-y-seguridad.md, apartado 5.1).
// TODO(core/api-keys): claves de solo lectura (RF-NUC-141) y límite de peticiones por clave
// (RF-NUC-148), las dos v1.
export {
  API_KEY_RETENTION_MS,
  cleanupApiKeys,
  createApiKey,
  listApiKeys,
  removeApiKey,
  resolveApiKeyAccess,
  revokeHouseholdApiKeys,
  revokeUserApiKeys,
  type ApiKeyAccess,
  type ApiKeyRequestOptions,
} from "./api-keys.service";
