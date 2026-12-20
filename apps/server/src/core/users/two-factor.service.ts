import type {
  AccountSecurity,
  RecoveryCodesOutput,
  TwoFactorConfirmInput,
  TwoFactorConfirmOutput,
  TwoFactorDisableOutput,
  TwoFactorProofInput,
  TwoFactorStartInput,
  TwoFactorStartOutput,
} from "@fogarr/core/contract";
import type { TwoFactorCrypto } from "@/core/auth";
import type { Actor } from "@/core/kernel";

export interface TwoFactorOptions {
  crypto: TwoFactorCrypto;
  verifyPassword(hash: string, password: string): Promise<boolean>;
  hashPassword(password: string): Promise<string>;
  clientIp: string | null;
  now: Date;
}

const pending = (): never => {
  throw new Error("sin implementar");
};

export const getAccountSecurity = async (_actor: Actor, _options: { ssoAvailable: boolean }): Promise<AccountSecurity> => pending();
export const startTwoFactor = async (_actor: Actor, _input: TwoFactorStartInput, _options: TwoFactorOptions): Promise<TwoFactorStartOutput> => pending();
export const confirmTwoFactor = async (
  _actor: Actor,
  _input: TwoFactorConfirmInput,
  _options: TwoFactorOptions & { sessionId: string | null },
): Promise<TwoFactorConfirmOutput> => pending();
export const disableTwoFactor = async (_actor: Actor, _input: TwoFactorProofInput, _options: TwoFactorOptions): Promise<TwoFactorDisableOutput> => pending();
export const regenerateRecoveryCodes = async (_actor: Actor, _input: TwoFactorProofInput, _options: TwoFactorOptions): Promise<RecoveryCodesOutput> => pending();
