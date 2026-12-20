// API pública de `@/core/users`: cuenta del usuario (docs/spec/01-nucleo.md, apartado 5.1).
// TODO(core/users): `me.remove`, administración de usuarios.
export { insertOwnedHousehold, insertUserAccount, type NewOwnedHousehold, type NewUserAccount } from "./accounts";
export { getMe } from "./me.service";
export { changePassword, type ChangePasswordOptions } from "./password.service";
export {
  completePasswordReset,
  createPasswordReset,
  PASSWORD_RESET_PATH,
  PASSWORD_RESET_TTL_MS,
  passwordResetLink,
  type CompletePasswordResetOptions,
  type CreatedPasswordReset,
} from "./password-reset.service";
export { updateMe } from "./profile.service";
export { register, type RegisterOptions } from "./registration.service";
export { createSsoProvisioner, unlinkSso, type SsoProvisionOptions, type UnlinkSsoOptions } from "./sso.service";
export {
  confirmTwoFactor,
  disableTwoFactor,
  disableTwoFactorByEmail,
  getAccountSecurity,
  regenerateRecoveryCodes,
  startTwoFactor,
  TWO_FACTOR_PENDING_MS,
  type TwoFactorOptions,
} from "./two-factor.service";
