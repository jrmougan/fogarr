import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import type { AuthEnv } from "@/core/config";
import { generateRecoveryCode, parseRecoveryCodeHashes, RECOVERY_CODE_COUNT, recoveryCodeHash } from "./recovery-codes";
import { generateTotpSecret, matchTotpStep, totpSecretBase32, totpUri } from "./totp";

/** Emisor que enseña la aplicación de autenticación. */
export const TOTP_ISSUER = "fogarr";

export interface NewTotpSecret {
  /** Como lo guarda (cifrado) y lo lee el plugin. */
  secret: string;
  /** Para teclearlo en la aplicación de autenticación. */
  base32: string;
  otpauthUri: string;
}

export interface NewRecoveryCodes {
  /** En claro: se entregan UNA vez y no se guardan ni se registran. */
  codes: string[];
  /** Valor de `core_two_factor.backupCodes`. */
  stored: string;
}

/** Todo lo que el resto del núcleo necesita del segundo factor sin conocer su formato. */
export interface TwoFactorCrypto {
  /** Cifra el secreto TOTP con el formato que lee el plugin de Better Auth. */
  encryptSecret(secret: string): Promise<string>;
  decryptSecret(encrypted: string): Promise<string>;
  newSecret(account: string): NewTotpSecret;
  /** Intervalo de 30 s al que corresponde el código, o `null`. No mira si ya se ha usado. */
  matchTotpStep(secret: string, code: string, now: Date): number | null;
  /** HMAC del código de recuperación normalizado, ligado a su usuario. */
  hashRecoveryCode(userId: string, code: string): string;
  newRecoveryCodes(userId: string): NewRecoveryCodes;
  /** Hashes guardados en `core_two_factor.backupCodes`. */
  readRecoveryCodes(stored: string): string[];
}

export function createTwoFactorCrypto(env: Pick<AuthEnv, "secret" | "recoveryCodeKey">): TwoFactorCrypto {
  // La MISMA clave que `ctx.context.secretConfig` del plugin: `createAuth` le pasa `env.secret`.
  const key = env.secret;
  const hashRecoveryCode = (userId: string, code: string) => recoveryCodeHash(env.recoveryCodeKey, userId, code);
  return {
    encryptSecret: (data) => symmetricEncrypt({ key, data }),
    decryptSecret: (data) => symmetricDecrypt({ key, data }),
    newSecret(account) {
      const secret = generateTotpSecret();
      return { secret, base32: totpSecretBase32(secret), otpauthUri: totpUri(secret, TOTP_ISSUER, account) };
    },
    matchTotpStep,
    hashRecoveryCode,
    newRecoveryCodes(userId) {
      const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
      return { codes, stored: JSON.stringify(codes.map((code) => hashRecoveryCode(userId, code))) };
    },
    readRecoveryCodes: parseRecoveryCodeHashes,
  };
}
