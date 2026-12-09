// API pública de `@/core/auth`: sesión de la web, asistente e inicio y cierre de sesión.
export { signIn, signOut, type SignInResult } from "./client";
export {
  defaultHouseholdId,
  loadSession,
  loadSetupRequired,
  markSetupDone,
  resetSession,
  safeRedirect,
  type Session,
  type SessionContext,
} from "./session";
