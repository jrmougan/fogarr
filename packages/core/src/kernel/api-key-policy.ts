/**
 * Reglas puras de las claves de API personales (docs/spec/01-nucleo.md, RF-NUC-140;
 * 03-tenancy-y-seguridad.md, apartado 5.1). Fuente única: el servidor decide con ellas y la
 * web las usa en `/account/api-keys`. Ninguna lee el reloj ni genera aleatoriedad.
 */

/** Prefijo de toda clave de API. El de los dispositivos es `fgd_`. */
export const API_KEY_PREFIX = "fgr_";
/** Una clave: `fgr_` + 32 bytes aleatorios en base64url (43 caracteres). */
export const API_KEY_PATTERN = /^fgr_[A-Za-z0-9_-]{43}$/;
/**
 * Lo que se guarda y se enseña para reconocer una clave en la lista: `fgr_` y sus cuatro
 * primeros caracteres (24 de sus 256 bits). No sirve para autenticarse.
 */
export const API_KEY_DISPLAY_PREFIX_LENGTH = 8;

/** Caducidades que se pueden elegir, en días. No hay claves sin caducidad. */
export const API_KEY_EXPIRY_DAYS = [30, 90, 365] as const;
export type ApiKeyExpiryDays = (typeof API_KEY_EXPIRY_DAYS)[number];
export const API_KEY_DEFAULT_EXPIRY_DAYS: ApiKeyExpiryDays = 90;

export const API_KEY_NAME_MAX_LENGTH = 60;
/** Claves vivas (sin revocar ni caducar) que puede tener una cuenta a la vez. */
export const API_KEY_MAX_ACTIVE = 25;

/** Por qué quedó revocada una clave (`core_api_key.revokedReason`). */
export const API_KEY_REVOKED_REASONS = ["USER", "PASSWORD_CHANGED", "PASSWORD_RESET", "MEMBER_LEFT", "USER_DISABLED"] as const;
export type ApiKeyRevokedReason = (typeof API_KEY_REVOKED_REASONS)[number];

const DAY_MS = 24 * 60 * 60_000;

/** Instante en el que caduca una clave creada en `now`. */
export function apiKeyExpiresAt(now: Date, days: ApiKeyExpiryDays = API_KEY_DEFAULT_EXPIRY_DAYS): Date {
  return new Date(now.getTime() + days * DAY_MS);
}

/** Parte visible de una clave (`fgr_AbCd`). */
export function apiKeyDisplayPrefix(key: string): string {
  return key.slice(0, API_KEY_DISPLAY_PREFIX_LENGTH);
}

/** ¿Ha caducado? El instante exacto de caducidad ya no vale. */
export function isApiKeyExpired(expiresAt: Date, now: Date): boolean {
  return expiresAt.getTime() <= now.getTime();
}
