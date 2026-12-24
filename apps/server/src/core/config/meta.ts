import type { ServerMeta } from "@fogarr/core/contract";
import { API_REVISION, API_VERSION, MIN_CLIENT_REVISION } from "@fogarr/api/revision";
import type { PublicConfig } from "./env";
import { SERVER_VERSION } from "./version";

/**
 * Identidad del servidor y negociación de versiones (`GET /api/v1/meta`, pública y sin
 * datos sensibles). Es lo primero que llama la aplicación al conectar.
 */
export function getServerMeta(config: PublicConfig): ServerMeta {
  return {
    app: "fogarr",
    serverVersion: SERVER_VERSION,
    api: { version: API_VERSION, revision: API_REVISION, minClientRevision: MIN_CLIENT_REVISION },
    instanceName: config.instanceName,
    features: {
      push: config.push,
      ocr: config.ocrEnabled,
      ephemeral: config.ephemeralEnabled,
      oidc: config.oidcEnabled,
      registration: config.registration,
      devicePairing: config.devicePairing,
      mail: config.mailEnabled,
    },
  };
}
