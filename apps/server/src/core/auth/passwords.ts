import bcrypt from "bcryptjs";
import { hashPassword as scryptHash, verifyPassword as scryptVerify } from "better-auth/crypto";

/** Hash de las contraseñas nuevas: scrypt, el de Better Auth (03-tenancy-y-seguridad.md, 5.1). */
export const hashPassword = (password: string): Promise<string> => scryptHash(password);

/** Los hashes heredados de killbill son bcrypt (`$2a$`, `$2b$`, `$2y$`). */
export function isLegacyBcryptHash(hash: string): boolean {
  return /^\$2[aby]\$/.test(hash);
}

export interface PasswordVerifierOptions {
  /**
   * Sustituye el hash bcrypt heredado por uno scrypt tras un inicio de sesión correcto. Si
   * falla, el inicio de sesión sigue adelante: se volverá a intentar en el siguiente.
   */
  upgradeLegacyHash(oldHash: string, newHash: string): Promise<void>;
  onUpgradeError(error: unknown): void;
}

/**
 * `verify` para Better Auth: scrypt para las contraseñas nuevas y bcrypt para las migradas
 * de killbill, que se re-hashean a scrypt al acertar. Nunca lanza por un hash mal formado:
 * devuelve `false`, igual que una contraseña incorrecta.
 */
export function createPasswordVerifier(options: PasswordVerifierOptions) {
  return async ({ hash, password }: { hash: string; password: string }): Promise<boolean> => {
    if (!isLegacyBcryptHash(hash)) {
      try {
        return await scryptVerify({ hash, password });
      } catch {
        return false;
      }
    }
    let valid = false;
    try {
      valid = await bcrypt.compare(password, hash);
    } catch {
      return false;
    }
    if (valid) {
      try {
        await options.upgradeLegacyHash(hash, await scryptHash(password));
      } catch (error) {
        options.onUpgradeError(error);
      }
    }
    return valid;
  };
}
