// SSO por OIDC (RF-NUC-16). Proveedor configurado con `FOGARR_OIDC_*`.
import type { BetterAuthOptions } from "better-auth";
import type { OidcEnv } from "@/core/config";
import type { Auth } from "../auth";

/** `core_account.providerId` del vínculo. */
export const SSO_PROVIDER_ID = "oidc";

/** El proveedor no responde, o su descubrimiento no es el del emisor configurado. */
export class SsoUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SsoUnavailableError";
  }
}

/** Identidad YA verificada (firma, emisor, audiencia, caducidad y `nonce` del ID token). */
export interface SsoIdentity {
  /** `core_account.accountId`: `<issuer>#<sub>`, para que cambiar de emisor no herede vínculos. */
  accountId: string;
  /** En minúsculas; `null` si el proveedor no lo da. */
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

/**
 * Decide qué hace una identidad que entra (NO cuando está vinculando): devuelve el correo de la
 * cuenta ya vinculada, crea la cuenta si el alta automática lo permite, o nada.
 */
export type ProvisionSsoAccount = (identity: SsoIdentity, options: { autoRegister: boolean }) => Promise<{ email: string } | null>;

export interface SsoHandlerDeps {
  oidc: OidcEnv;
  publicUrl: string;
  build(sso: Pick<BetterAuthOptions, "plugins" | "account" | "databaseHooks" | "onAPIError">): Auth;
  provision: ProvisionSsoAccount;
}

export function createSsoHandler(_deps: SsoHandlerDeps): (request: Request) => Promise<Response> {
  return async () => {
    throw new SsoUnavailableError("sin implementar");
  };
}
