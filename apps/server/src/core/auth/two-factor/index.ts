// Segundo factor TOTP (RF-NUC-15). El plugin `twoFactor` de Better Auth lleva SOLO el segundo
// paso del inicio de sesión (reto, intentos y bloqueo); la gestión es de
// `@/core/users/two-factor.service.ts`, que escribe filas compatibles con él.
export { createTwoFactorCrypto, type NewRecoveryCodes, type NewTotpSecret, type TwoFactorCrypto } from "./crypto";
export { pruneTwoFactorFailures, settleTwoFactorFailures, TWO_FACTOR_FAILURE_ALERT, TWO_FACTOR_FAILURE_RETENTION_MS } from "./failure-alert";
export { twoFactorPlugins } from "./plugins";
