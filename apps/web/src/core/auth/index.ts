// API pública de `@/core/auth`: sesión de la web, asistente e inicio y cierre de sesión.
export {
  signIn,
  signOut,
  startSso,
  startSsoLink,
  verifySecondFactor,
  type SecondFactorKind,
  type SecondFactorResult,
  type SignInResult,
  type SsoStartResult,
} from "./client";
export { loginSearch, ssoErrorSearch, type LoginSearch } from "./search";
export {
  confirmSession,
  defaultHouseholdId,
  loadSession,
  loadSetupRequired,
  markSetupDone,
  resetSession,
  safeRedirect,
  type Session,
  type SessionContext,
} from "./session";
