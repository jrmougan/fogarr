// API pública de `@/core/auth`: conexión con el servidor, emparejamiento y credencial del dispositivo.
export { ConnectionProvider, useConnection, type Blocked, type BlockReason, type Connection, type LocalStorage } from "./connection";
export {
  createDeviceAuth,
  DeviceRevokedError,
  NotPairedError,
  RefreshUnavailableError,
  type CredentialStore,
  type DeviceAuth,
  type SendWithToken,
  type StoredCredentials,
} from "./device-auth";
export { pairLinkInbox, redirectSystemPath } from "./link-inbox";
export { deviceInfo, openInBrowser, openPairSession } from "./native";
export { isPairLink, parsePairLink, type PairLink } from "./pair-link";
export { createPairingFlow, PAIR_FLOW_TTL_MS, type PairFailure, type PairingFlow, type PairOutcome } from "./pairing";
export { isLocalHost, normalizeServerUrl, webUrl, type ServerUrlResult } from "./server-url";
export { PUSH_ASKED_KEY, PUSH_CHOICE_KEY, type ServerRecord } from "./server-record";
