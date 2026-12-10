// API pública de `@/core/push`: avisos push de la aplicación (RF-NUC-91). El contenido es
// genérico por defecto; el destino real se pide al servidor al tocar el aviso.
export { householdOfPath, openFromPush, parsePushData, type OpenPushDeps, type OpenPushOutcome, type PushTarget } from "./open";
export { PushOpenHandler, PushProvider, usePush, usePushOpenHandler, type PushControls } from "./push-provider";
export { createPushRegistration, type PermissionState, type PushApi, type PushPort, type PushPrefs, type PushRegistration, type PushState } from "./registration";
