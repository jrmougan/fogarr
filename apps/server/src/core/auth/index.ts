// API pública de `@/core/auth`.
// TODO(core/auth): Better Auth (`auth.ts`, montado en `src/app.ts` bajo /api/auth/*), sesiones,
// invitados y claves de API. Véase docs/arquitectura/03-tenancy-y-seguridad.md, apartado 5.
export {
  API_KEY_PREFIX,
  DEVICE_ACCESS_TOKEN_PREFIX,
  DEVICE_REFRESH_TOKEN_PREFIX,
  InvalidCredentialError,
  SESSION_COOKIE,
  readCredential,
  resolveActor,
  type Credential,
} from "./resolve-actor";
