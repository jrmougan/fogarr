// Segundo factor TOTP (RF-NUC-15). El plugin `twoFactor` de Better Auth lleva SOLO el segundo
// paso del inicio de sesión (reto, intentos y bloqueo); la gestión es de
// `@/core/users/two-factor.service.ts`, que escribe filas compatibles con él.
export { createTwoFactorCrypto, type NewRecoveryCodes, type NewTotpSecret, type TwoFactorCrypto } from "./crypto";
export { twoFactorPlugins } from "./plugins";
