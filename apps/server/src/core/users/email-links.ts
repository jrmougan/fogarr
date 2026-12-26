import { createHash } from "node:crypto";
import type { Transaction } from "kysely";
import type { DB } from "@/core/db";
import { generateResetToken, hasTokenShape } from "./reset-token";

// Enlaces que verifican o cambian el correo de una cuenta (docs/spec/01-nucleo.md, RF-NUC-176 y
// RF-NUC-177). Viven en `core_account_email`; del token solo se guarda el sha256.

export const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60_000;
export const EMAIL_CHANGE_TTL_MS = 60 * 60_000;
/** Un aviso a la dirección anterior que no ha podido salir en este tiempo ya no se envía. */
export const EMAIL_NOTICE_TTL_MS = 24 * 60 * 60_000;

export const generateEmailToken = generateResetToken;
export const emailTokenHash = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");
/** Como `emailTokenHash`, o `null` si el texto no tiene forma de token (no se consulta la base de datos). */
export const lookupEmailTokenHash = (token: string): string | null => (hasTokenShape(token) ? emailTokenHash(token) : null);

/**
 * Anula los enlaces de correo pendientes de una cuenta, que ya está bloqueada (`lockUser`). Los avisos a la
 * dirección anterior se quedan: siguen siendo ciertos.
 */
export async function cancelEmailLinks(trx: Transaction<DB>, userId: string): Promise<void> {
  await trx.deleteFrom("core_account_email").where("userId", "=", userId).where("kind", "in", ["VERIFY", "CHANGE"]).execute();
}
