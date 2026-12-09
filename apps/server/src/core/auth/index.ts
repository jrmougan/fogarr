// API pública de `@/core/auth`: Better Auth (sesiones web), la puerta de `/api/auth/*` y
// `resolveActor`. Véase docs/arquitectura/03-tenancy-y-seguridad.md, apartado 5.
// TODO(core/auth): 2FA y OIDC. Las credenciales de dispositivo: `@/core/devices`; las claves
// de API: `@/core/api-keys`.
export { createAuthService, type AuthService } from "./auth";
export { AUTH_BASE_PATH, createAuthHttpHandler, EXPOSED_AUTH_ROUTES, type AuthHttpHandler } from "./http";
export { hashPassword, isLegacyBcryptHash } from "./passwords";
export {
  API_KEY_PREFIX,
  createResolveActor,
  DEVICE_ACCESS_TOKEN_PREFIX,
  DEVICE_REFRESH_TOKEN_PREFIX,
  InvalidCredentialError,
  SECURE_COOKIE_PREFIX,
  SESSION_COOKIE,
  readCredential,
  type Credential,
  type ResolveActor,
  type WebSession,
} from "./resolve-actor";
