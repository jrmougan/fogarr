import type { ChangePasswordInput, ChangePasswordOutput } from "@fogarr/core/contract";
import { DeniedError, ForbiddenError, RateLimitedError, UnauthorizedError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { revokeUserApiKeys } from "@/core/api-keys";
import { getRootDb } from "@/core/db/root";
import { revokeUserDevices } from "@/core/devices";
import { isWebSession, type Actor } from "@/core/kernel";
import { consumeRateLimit, PASSWORD_CHANGE_RULE } from "@/core/rate-limit";
import { cancelEmailLinks } from "./email-links";
import { lockUser } from "./lock-user";
import { deletePasswordResets } from "./password-reset.service";
import { deletePendingChallenges } from "./two-factor.service";

export interface ChangePasswordOptions {
  /** `core_session.id` de la sesión web que hace la petición; `null` si no llega por una. */
  sessionId: string | null;
  clientIp: string | null;
  hashPassword(password: string): Promise<string>;
  /** El verificador del inicio de sesión: scrypt, o bcrypt heredado de killbill. */
  verifyPassword(hash: string, password: string): Promise<boolean>;
  now: Date;
}

/**
 * Hash con el que se «verifica» cuando la cuenta no tiene contraseña: el intento cuesta lo
 * mismo que uno normal y falla siempre.
 */
let fillerHash: Promise<string> | null = null;

/**
 * Cambia la contraseña del actor (`contract.core.me.changePassword`, RF-NUC-13).
 *
 *  - Solo con SESIÓN WEB: ni una credencial de dispositivo ni una clave de API pueden
 *    (03-tenancy-y-seguridad.md, apartado 5.3).
 *  - Exige la contraseña actual. Cada intento, acierte o no, cuenta para el límite por
 *    USUARIO: con una sesión robada no se puede probar contraseñas sin tope.
 *  - La nueva contraseña y el cierre de las DEMÁS sesiones del usuario van en una
 *    transacción: o las dos cosas o ninguna. La sesión que hace el cambio sigue viva.
 *  - Anula los enlaces de restablecimiento pendientes de la cuenta: tras un cambio hecho con
 *    la contraseña actual, un enlace anterior ya no debe poder pisarla.
 *
 *  - Anula también los enlaces de correo pendientes: quien pidió cambiarlo sabía la contraseña
 *    anterior (RF-NUC-177).
 *
 *  - «Desvincular también todos los dispositivos» (`revokeDevices`, marcado por defecto: si
 *    no viene, vale `true`): en la misma transacción, todos quedan revocados
 *    (`PASSWORD_CHANGED`) y su siguiente petición recibe 401 `DEVICE_REVOKED`.
 *
 *  - TODAS las claves de API de la cuenta quedan revocadas (`PASSWORD_CHANGED`) en la misma
 *    transacción, sin casilla: quien conocía la contraseña pudo crear una.
 *
 *  - Queda en el historial de seguridad (`password.changed`, RF-NUC-156).
 *
 *  - Borra los inicios de sesión a medias (segundo paso pendiente, RF-NUC-15), abiertos con la
 *    contraseña anterior. El segundo factor NO se desactiva.
 *
 * La cuenta es siempre la del actor: la entrada no lleva identificador de usuario.
 */
export async function changePassword(actor: Actor, input: ChangePasswordInput, options: ChangePasswordOptions): Promise<ChangePasswordOutput> {
  const { userId } = actor;
  const { sessionId, now } = options;
  if (!isWebSession(actor) || !userId || !sessionId) {
    throw new ForbiddenError("Cambiar la contraseña exige una sesión web");
  }
  const verdict = await consumeRateLimit(`password-change:${userId}`, PASSWORD_CHANGE_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });

  const root = getRootDb();
  const account = await root
    .selectFrom("core_account")
    .select(["id", "password"])
    .where("userId", "=", userId)
    .where("providerId", "=", "credential")
    .executeTakeFirst();
  fillerHash ??= options.hashPassword("fogarr-sin-contraseña");
  const valid = await options.verifyPassword(account?.password ?? (await fillerHash), input.currentPassword);
  if (!account?.password || !valid) throw new DeniedError("PASSWORD_INCORRECT", "La contraseña actual no es correcta");

  const passwordHash = await options.hashPassword(input.newPassword);
  return root.transaction().execute(async (trx) => {
    // Desactivada mientras se calculaba el hash: no queda una contraseña nueva para cuando se reactive.
    if ((await lockUser(trx, userId))?.disabledAt !== null) throw new UnauthorizedError("La cuenta está desactivada");
    // Lo comprobado antes del bloqueo puede no valer ya: de dos cambios a la vez, el segundo encontraría su
    // sesión cerrada o la contraseña cambiada, y no debe pisar al primero.
    const session = await trx.selectFrom("core_session").select("id").where("id", "=", sessionId).where("userId", "=", userId).where("expiresAt", ">", now).executeTakeFirst();
    if (!session) throw new UnauthorizedError("La sesión ya no vale");
    const current = await trx.selectFrom("core_account").select("password").where("id", "=", account.id).executeTakeFirst();
    // El hash también cambia al re-hashear uno heredado de killbill: por eso se vuelve a verificar.
    if (!current?.password || (current.password !== account.password && !(await options.verifyPassword(current.password, input.currentPassword)))) {
      throw new DeniedError("PASSWORD_INCORRECT", "La contraseña actual no es correcta");
    }
    await trx.updateTable("core_account").set({ password: passwordHash, updatedAt: now }).where("id", "=", account.id).execute();
    // La sesión que sigue viva pierde la confirmación de `/admin`: se hizo con la contraseña anterior.
    await trx.updateTable("core_session").set({ adminConfirmedAt: null }).where("id", "=", sessionId).execute();
    const closed = await trx
      .deleteFrom("core_session")
      .where("userId", "=", userId)
      .where("id", "!=", sessionId)
      .returning("id")
      .execute();
    await trx.insertInto("core_security_event").values({ id: createId(), userId, kind: "password.changed", ip: options.clientIp, createdAt: now }).execute();
    await deletePasswordResets(trx, userId);
    await cancelEmailLinks(trx, userId);
    await deletePendingChallenges(trx, userId);
    const revokedDevices = input.revokeDevices === false ? 0 : await revokeUserDevices(trx, userId, { reason: "PASSWORD_CHANGED", now, ip: options.clientIp });
    const revokedApiKeys = await revokeUserApiKeys(trx, userId, { reason: "PASSWORD_CHANGED", now, ip: options.clientIp });
    return { revokedSessions: closed.length, revokedDevices, revokedApiKeys };
  });
}
