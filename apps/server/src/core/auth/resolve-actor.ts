import type { Actor } from "@/core/kernel";

/** Prefijos de los tokens al portador (05-clientes-y-api.md, apartado 4.6). */
export const DEVICE_ACCESS_TOKEN_PREFIX = "fgd_a_";
export const DEVICE_REFRESH_TOKEN_PREFIX = "fgd_r_";
export const API_KEY_PREFIX = "fgr_";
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
  constructor(readonly reason: "invalid" | "revoked" = "invalid") {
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
}

export type ResolveActor = (request: Request, responseHeaders?: Headers) => Promise<Actor | null>;

/**
 * Único código que lee credenciales de una petición (03-tenancy-y-seguridad.md, 5.3).
 * Devuelve `null` si la petición es anónima y lanza `InvalidCredentialError` si trae una
 * credencial que no vale. Si la sesión se renueva, la cookie nueva se añade a `responseHeaders`.
 *
 * Solo resuelve usuarios con cuenta y sesión web. TODO(core/devices): `fgd_a_…` (credencial
 * de dispositivo) y `fgr_…` (clave de API) siguen rechazándose: con cabecera `Authorization`
 * la cookie se ignora y la respuesta es 401, sin probar otras vías. Los invitados están
 * aplazados sin fecha (docs/decisiones/0008-decisiones-de-alcance.md, punto 4).
 */
export function createResolveActor(deps: ResolveActorDeps): ResolveActor {
  return async (request, responseHeaders) => {
    const credential = readCredential(request);
    switch (credential.kind) {
      case "none":
        return null;
      case "invalid":
      case "device":
      case "apiKey":
        throw new InvalidCredentialError();
      case "session": {
        const session = await deps.getSession(request.headers);
        if (!session || session.disabled) throw new InvalidCredentialError();
        for (const cookie of session.setCookies) responseHeaders?.append("set-cookie", cookie);
        return { kind: "user", userId: session.userId, deviceId: null };
      }
    }
  };
}
