import { API_KEY_PREFIX } from "@fogarr/core/kernel";
import type { Actor } from "@/core/kernel";

/** Prefijos de los tokens al portador (05-clientes-y-api.md, apartado 4.6). */
export const DEVICE_ACCESS_TOKEN_PREFIX = "fgd_a_";
export const DEVICE_REFRESH_TOKEN_PREFIX = "fgd_r_";
export { API_KEY_PREFIX };
/** Nombre de la cookie de sesión. Con `Secure`, Better Auth le antepone `__Secure-`. */
export const SESSION_COOKIE = "fogarr_session";
export const SECURE_COOKIE_PREFIX = "__Secure-";

export type Credential =
  | { kind: "device"; token: string }
  | { kind: "apiKey"; token: string }
  | { kind: "session"; token: string }
  | { kind: "invalid" }
  | { kind: "none" };

/**
 * Clasifica la credencial de una petición SIN validarla. Si hay cabecera `Authorization`,
 * la cookie se ignora, y un token con formato desconocido es inválido (401 sin probar
 * otras vías).
 */
export function readCredential(request: Request): Credential {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
    const token = match?.[1];
    if (!token) return { kind: "invalid" };
    if (token.startsWith(DEVICE_ACCESS_TOKEN_PREFIX)) return { kind: "device", token };
    if (token.startsWith(API_KEY_PREFIX)) return { kind: "apiKey", token };
    return { kind: "invalid" };
  }
  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if ((name === SESSION_COOKIE || name === `${SECURE_COOKIE_PREFIX}${SESSION_COOKIE}`) && rest.length > 0) {
      return { kind: "session", token: rest.join("=") };
    }
  }
  return { kind: "none" };
}

export class InvalidCredentialError extends Error {
  constructor(
    /** `rate-limited`: demasiados `Bearer` fallidos desde esa IP, o demasiadas peticiones con esa clave de API (429). */
    readonly reason: "invalid" | "revoked" | "rate-limited" = "invalid",
    readonly retryAfterSeconds = 0,
  ) {
    super("Credencial no válida");
    this.name = "InvalidCredentialError";
  }
}

/** Sesión web válida, tal como la devuelve el almacén de sesiones (Better Auth). */
export interface WebSession {
  /** `core_session.id`: permite cerrar «todas las demás» sin tocar la que hace la petición. */
  sessionId: string;
  userId: string;
  /** La cuenta está desactivada: su sesión no autentica. */
  disabled: boolean;
  /** Cabeceras `Set-Cookie` que renuevan la cookie cuando la sesión se alarga. */
  setCookies: readonly string[];
}

export interface ResolveActorDeps {
  /**
   * Valida la cookie de sesión contra `core_session` EN CADA PETICIÓN (firma, existencia y
   * caducidad). `null` si no vale: cerrada, borrada, caducada o manipulada.
   */
  getSession(headers: Headers): Promise<WebSession | null>;
  /**
   * Valida un *token* de acceso de dispositivo contra `core_device` EN CADA PETICIÓN
   * (`resolveDeviceAccess` de `@/core/devices`). Solo distingue «revocado» de «no vale».
   */
  resolveDevice(token: string, clientIp: string | null): Promise<{ ok: true; userId: string; deviceId: string } | { ok: false; reason: "invalid" | "revoked" }>;
  /**
   * Valida una clave de API contra `core_api_key` EN CADA PETICIÓN (`resolveApiKeyAccess` de
   * `@/core/api-keys`). No dice por qué falla: mal formada, desconocida, revocada, caducada
   * o de una cuenta desactivada son el mismo 401.
   */
  resolveApiKey(token: string, clientIp: string | null): Promise<{ ok: true; userId: string; apiKeyId: string; householdId: string | null; readOnly: boolean } | { ok: false }>;
  /** Anota una petición de una clave de API válida y dice si cabe en su límite por minuto (RF-NUC-148). */
  countApiKeyRequest(apiKeyId: string): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
  /**
   * Anota un `Authorization: Bearer` fallido de esa IP y dice si aún se le responde 401
   * (`allowed`) o ya 429. Los contadores viven en `core_rate_limit`.
   */
  countBearerFailure(clientIp: string | null): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
}

export type ResolveActor = (request: Request, responseHeaders?: Headers, clientIp?: string | null) => Promise<Actor | null>;

/**
 * Único código que lee credenciales de una petición (03-tenancy-y-seguridad.md, 5.3).
 * Devuelve `null` si la petición es anónima y lanza `InvalidCredentialError` si trae una
 * credencial que no vale. Si la sesión se renueva, la cookie nueva se añade a `responseHeaders`.
 *
 * Con cabecera `Authorization` la cookie se IGNORA y nunca se prueba otra vía: `fgd_a_…` es
 * una credencial de dispositivo (usuario con `deviceId`), `fgr_…` es una clave de API
 * (`kind = "api"`, con su identificador y el hogar al que está limitada) y cualquier otra
 * cosa no vale. Todo `Bearer` fallido cuenta para el límite por IP. Los invitados están
 * aplazados sin fecha
 * (docs/decisiones/0008-decisiones-de-alcance.md, punto 4).
 */
export function createResolveActor(deps: ResolveActorDeps): ResolveActor {
  const bearerFailure = async (reason: "invalid" | "revoked", clientIp: string | null): Promise<never> => {
    const verdict = await deps.countBearerFailure(clientIp);
    throw verdict.allowed ? new InvalidCredentialError(reason) : new InvalidCredentialError("rate-limited", verdict.retryAfterSeconds);
  };
  return async (request, responseHeaders, clientIp = null) => {
    const credential = readCredential(request);
    switch (credential.kind) {
      case "none":
        return null;
      case "invalid":
        return bearerFailure("invalid", clientIp);
      case "apiKey": {
        const key = await deps.resolveApiKey(credential.token, clientIp);
        if (!key.ok) return bearerFailure("invalid", clientIp);
        const quota = await deps.countApiKeyRequest(key.apiKeyId);
        if (!quota.allowed) throw new InvalidCredentialError("rate-limited", quota.retryAfterSeconds);
        return { kind: "api", userId: key.userId, deviceId: null, apiKey: { id: key.apiKeyId, householdId: key.householdId, readOnly: key.readOnly } };
      }
      case "device": {
        const device = await deps.resolveDevice(credential.token, clientIp);
        if (!device.ok) return bearerFailure(device.reason, clientIp);
        return { kind: "user", userId: device.userId, deviceId: device.deviceId };
      }
      case "session": {
        const session = await deps.getSession(request.headers);
        if (!session || session.disabled) throw new InvalidCredentialError();
        for (const cookie of session.setCookies) responseHeaders?.append("set-cookie", cookie);
        return { kind: "user", userId: session.userId, deviceId: null };
      }
    }
  };
}
