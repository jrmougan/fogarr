// API pública de `@/core/account`: sesiones, historial de seguridad y borrado de la cuenta propia.
export { checkAccountRemoval, removeAccount } from "./removal.service";
export { listSecurityEvents } from "./security-events.service";
export { listSessions, removeOtherSessions, removeSession, type SessionCall } from "./sessions.service";
