// Segundo factor TOTP (RF-NUC-15).
import type { BetterAuthPlugin } from "better-auth";
import { twoFactor } from "better-auth/plugins/two-factor";
import type { AuthEnv } from "@/core/config";

export interface TwoFactorCrypto {
  /** Cifra el secreto TOTP con el formato que lee el plugin de Better Auth. */
  encryptSecret(secret: string): Promise<string>;
  decryptSecret(encrypted: string): Promise<string>;
  /** HMAC del código de recuperación normalizado, ligado a su usuario. */
  hashRecoveryCode(userId: string, code: string): string;
}

export function createTwoFactorCrypto(_env: Pick<AuthEnv, "secret" | "recoveryCodeKey">): TwoFactorCrypto {
  const pending = () => {
    throw new Error("sin implementar");
  };
  return { encryptSecret: pending, decryptSecret: pending, hashRecoveryCode: pending };
}

export function twoFactorPlugins(_crypto: TwoFactorCrypto): BetterAuthPlugin[] {
  return [twoFactor({ twoFactorTable: "core_two_factor" })];
}
