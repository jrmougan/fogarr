/**
 * Seguridad y vida de la cuenta (docs/spec/01-nucleo.md, RF-NUC-14, 17, 28 y 156). Listas
 * cerradas que comparten el servidor y la web.
 */

/**
 * Una cuenta SIN contraseña (solo SSO) confirma quién es volviendo a entrar: vale una sesión
 * abierta hace menos de 10 minutos. Quien tiene contraseña la escribe siempre.
 */
export const RECENT_SIGN_IN_MS = 10 * 60_000;

/** Días para arrepentirse de borrar un hogar (RF-NUC-28). */
export const HOUSEHOLD_REMOVAL_DAYS = 7;

/** Cómo se confirma: con la contraseña o, en una cuenta que no tiene, volviendo a entrar. */
export type IdentityConfirmationMethod = "password" | "signIn";

/** Qué nombre queda en los hogares compartidos al borrar la cuenta. */
export const REMOVED_ACCOUNT_NAMES = ["keep", "anonymize"] as const;
export type RemovedAccountName = (typeof REMOVED_ACCOUNT_NAMES)[number];

/**
 * Clases conocidas del historial de seguridad (`core_security_event.kind`). El texto lo pone el
 * cliente (`core.account.history.kinds.<clase con _ en vez de .>`); una desconocida se enseña genérica.
 */
export const SECURITY_EVENT_KINDS = [
  "device.paired",
  "device.revoked",
  "device.reuseDetected",
  "apiKey.created",
  "apiKey.revoked",
  "session.revoked",
  "password.changed",
  "password.reset",
  "identity.confirmationFailed",
  "email.verificationRequested",
  "email.verified",
  "email.changeRequested",
  "email.changed",
  "household.removalRequested",
  "household.restored",
  "household.deleted",
  "twoFactor.enabled",
  "twoFactor.disabled",
  "twoFactor.recoveryCodeUsed",
  "twoFactor.recoveryCodesRegenerated",
  "twoFactor.codeFailed",
  "twoFactor.failuresAlerted",
  "sso.linked",
  "sso.unlinked",
  "admin.userCreated",
  "admin.userDisabled",
  "admin.userEnabled",
  "admin.adminGranted",
  "admin.adminRevoked",
  "admin.resetLinkCreated",
  "admin.twoFactorRemoved",
  "admin.deviceRevoked",
  "admin.chatProfileSet",
  "admin.householdQuotaSet",
  "admin.settingsChanged",
  "admin.backupRequested",
  "admin.confirmationFailed",
] as const;
export type SecurityEventKind = (typeof SECURITY_EVENT_KINDS)[number];
