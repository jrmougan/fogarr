import type { Actor } from "@/core/kernel";

/** Prefijos de los tokens al portador (05-clientes-y-api.md, apartado 4.6). */
export const DEVICE_ACCESS_TOKEN_PREFIX = "fgd_a_";
export const DEVICE_REFRESH_TOKEN_PREFIX = "fgd_r_";
export const API_KEY_PREFIX = "fgr_";
export const SESSION_COOKIE = "fogarr_session";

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
    if (name === SESSION_COOKIE && rest.length > 0) return { kind: "session", token: rest.join("=") };
  }
  return { kind: "none" };
}

export class InvalidCredentialError extends Error {
  constructor(readonly reason: "invalid" | "revoked" = "invalid") {
    super("Credencial no válida");
    this.name = "InvalidCredentialError";
  }
}

/**
 * Único código que lee credenciales de una petición (03-tenancy-y-seguridad.md, 5.3).
 * Devuelve `null` si la petición es anónima y lanza `InvalidCredentialError` si trae una
 * credencial que no vale.
 *
 * TODO(core/auth): LA AUTENTICACIÓN COMPLETA ESTÁ PENDIENTE. Falta:
 *  1. `fgd_a_…` → buscar `accessTokenHash` (sha256) en `core_device`, comparar en tiempo
 *     constante, comprobar `revokedAt` y caducidad → actor `user` con `deviceId`.
 *  2. `fgr_…` → clave de API de Better Auth → actor `api`.
 *  3. Cookie de sesión de Better Auth (`core_session`) → actor `user` o `guest`, con
 *     comprobación de `Origin` en las mutaciones (CSRF).
 * Hasta entonces toda credencial se rechaza y solo funcionan las rutas `public`.
 */
export async function resolveActor(request: Request): Promise<Actor | null> {
  const credential = readCredential(request);
  switch (credential.kind) {
    case "none":
      return null;
    case "invalid":
      throw new InvalidCredentialError();
    case "device":
    case "apiKey":
    case "session":
      throw new InvalidCredentialError();
  }
}
