// SSO por OIDC (RF-NUC-16). Proveedor configurado con `FOGARR_OIDC_*`.
export { createSsoHandler } from "./handler";
export { accountIdOf } from "./identity";
export { SSO_PROVIDER_ID, SsoUnavailableError, type ProvisionSsoAccount, type SsoHandlerDeps, type SsoIdentity } from "./types";
