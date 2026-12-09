/**
 * Reglas puras del emparejamiento de dispositivos (docs/spec/01-nucleo.md, RF-NUC-153 a
 * RF-NUC-156; 05-clientes-y-api.md, apartado 4). Fuente única: el servidor decide con ellas,
 * la web las usa en `/pair` y en `/account/devices`, y la aplicación las usará para leer el
 * código QR y el retorno de `fogarr://pair`. Ninguna lee el reloj ni genera aleatoriedad.
 */

export const DEVICE_PLATFORMS = ["IOS", "ANDROID"] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/** Por qué quedó revocado un dispositivo (`core_device.revokedReason`). */
export const DEVICE_REVOKED_REASONS = [
  "USER",
  "ADMIN",
  "REUSE_DETECTED",
  "EXPIRED",
  "USER_DELETED",
  "USER_DISABLED",
  "PASSWORD_CHANGED",
  "PASSWORD_RESET",
] as const;
export type DeviceRevokedReason = (typeof DEVICE_REVOKED_REASONS)[number];

/** Un código de emparejamiento caduca a los 5 minutos (RF-NUC-153). */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;
/** El *token* de acceso vale 1 hora (RF-NUC-155). */
export const DEVICE_ACCESS_TOKEN_TTL_MS = 60 * 60_000;
/** Tras renovar, el *token* de refresco anterior sigue valiendo 60 segundos (RF-NUC-155). */
export const DEVICE_REFRESH_GRACE_MS = 60_000;
/** Un dispositivo caduca a los 90 días sin uso (RF-NUC-155 y RF-NUC-156). */
export const DEVICE_IDLE_TTL_MS = 90 * 24 * 60 * 60_000;

export const DEVICE_NAME_MAX_LENGTH = 60;

/**
 * Alfabeto del código QR que también se teclea a mano (RF-NUC-154): 30 símbolos sin
 * ambigüedades (ni 0/O, ni 1/I/L, ni U). 8 caracteres son unos 39 bits; lo protegen la
 * caducidad de 5 minutos, el uso único y el límite de canjes por IP.
 */
export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
export const PAIRING_SHORT_CODE_LENGTH = 8;
export const PAIRING_SHORT_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{8}$/;
/** Código del flujo A: `base64url` de 32 bytes (43 caracteres). Nadie lo teclea. */
export const PAIRING_LONG_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Código tal como se guarda y se compara, o `null` si no tiene forma de código. El código
 * corto admite minúsculas, espacios y guiones al teclearlo («abcd-2345»).
 */
export function normalizePairingCode(text: string): string | null {
  const value = text.trim();
  if (PAIRING_LONG_CODE_PATTERN.test(value)) return value;
  const short = value.replace(/[\s-]/g, "").toUpperCase();
  return PAIRING_SHORT_CODE_PATTERN.test(short) ? short : null;
}

/** Código corto en dos grupos de cuatro, para leerlo en pantalla: `ABCD-2345`. */
export function formatPairingCode(code: string): string {
  return code.length === PAIRING_SHORT_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** PKCE (RFC 7636): el reto es `base64url(sha256(verificador))`, 43 caracteres. Solo S256. */
export const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const PKCE_METHOD = "S256";
/** Verificador: de 43 a 128 caracteres no reservados. */
export const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
/** `state` que la aplicación genera y recibe de vuelta sin cambios. */
export const PAIR_STATE_PATTERN = /^[A-Za-z0-9._~-]{8,128}$/;

/**
 * ÚNICO destino al que la web devuelve el control tras aprobar un emparejamiento
 * (RF-NUC-153). Es una constante del código: no se lee de la URL ni lo devuelve el servidor.
 */
export const PAIR_RETURN_TARGET = "fogarr://pair";

/** `fogarr://pair?code=…&state=…`: el retorno del flujo A. Los valores van siempre codificados. */
export function buildPairReturnUrl(code: string, state: string): string {
  return `${PAIR_RETURN_TARGET}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
}

/** `fogarr://pair?server=<FOGARR_URL>&code=<código>`: el contenido del QR del flujo B. */
export function buildPairQrContent(serverUrl: string, code: string): string {
  return `${PAIR_RETURN_TARGET}?server=${encodeURIComponent(serverUrl.replace(/\/+$/, ""))}&code=${encodeURIComponent(code)}`;
}

export function isDevicePlatform(value: string): value is DevicePlatform {
  return (DEVICE_PLATFORMS as readonly string[]).includes(value);
}

/** Plataforma de un parámetro de URL (`ios`, `android`, en cualquier caja), o `null`. */
export function parseDevicePlatform(value: string): DevicePlatform | null {
  const upper = value.trim().toUpperCase();
  return isDevicePlatform(upper) ? upper : null;
}
