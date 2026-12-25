// API pública de `@/core/users`: cuenta del usuario (docs/spec/01-nucleo.md, apartado 5.1).
// La administración de cuentas ajenas está en `@/core/admin`. Borrar la propia, en `@/core/account`.
export { insertUser, insertUserAccount, type NewUser, type NewUserAccount } from "./accounts";
export { cancelEmailLinks } from "./email-links";
export { ACCOUNT_EMAIL_JOB, ACCOUNT_EMAIL_MAX_ATTEMPTS, accountEmailJob, accountEmailRetryDelayMs, CONFIRM_EMAIL_PATH, deliverAccountEmail, type AccountEmailResult } from "./email-mail.service";
export { changeEmail, confirmEmail, sendEmailVerification } from "./email.service";
export { lockUser } from "./lock-user";
export { getMe } from "./me.service";
export { changePassword, type ChangePasswordOptions } from "./password.service";
export {
  completePasswordReset,
  createPasswordReset,
  deletePasswordResets,
  issuePasswordReset,
  PASSWORD_RESET_PATH,
  PASSWORD_RESET_TTL_MS,
  passwordResetLink,
  type CompletePasswordResetOptions,
  type CreatedPasswordReset,
} from "./password-reset.service";
export { passwordResetMailJob, requestPasswordReset, settlePasswordResetRequests } from "./password-reset-request.service";
export { updateMe } from "./profile.service";
export { register, type RegisterOptions } from "./registration.service";
export { createSsoProvisioner, unlinkSso, type SsoProvisionOptions, type UnlinkSsoOptions } from "./sso.service";
export {
  confirmTwoFactor,
  deletePendingChallenges,
  disableTwoFactor,
  disableTwoFactorByEmail,
  getAccountSecurity,
  regenerateRecoveryCodes,
  removeTwoFactor,
  startTwoFactor,
  TWO_FACTOR_PENDING_MS,
  type TwoFactorOptions,
} from "./two-factor.service";
