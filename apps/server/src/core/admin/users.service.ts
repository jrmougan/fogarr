import type { Kysely, Transaction } from "kysely";
import type { AdminPasswordLink, AdminUser, AdminUserCreated, AdminUserCreateInput, AdminUserListInput, AdminUserUpdateInput, AdminUserUpdateOutput } from "@fogarr/core/contract";
import { FeatureDisabledError, FIRST_PASSWORD_TTL_MS, initialModules, PolicyError, RateLimitedError, type ModuleId } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { revokeUserApiKeys } from "@/core/api-keys";
import { instantFromDb, jsonb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { deletePendingPairings, revokeUserDevices } from "@/core/devices";
import { insertOwnedHousehold } from "@/core/households";
import { recordAdminEvent, requireInstanceAdmin, type AdminEventKind } from "@/core/instance";
import { revokeUserInvites } from "@/core/invites";
import { isChatActive } from "@/core/notifications";
import { ADMIN_PASSWORD_LINK_RULE, consumeRateLimit } from "@/core/rate-limit";
import { cancelEmailLinks, deletePasswordResets, deletePendingChallenges, insertUser, issuePasswordReset, lockUser, PASSWORD_RESET_TTL_MS, passwordResetLink, removeTwoFactor } from "@/core/users";
import { adminConfig, type AdminCall, type ConfirmableCall } from "./config";
import { confirmedTransaction, requireConfirmedAdmin } from "./confirmation.service";
import { canSignIn, readAdminUser, readAdminUsers, userNotFound } from "./users-read";
import { notifyAccountOwner } from "./users-write";

// Cuentas de la instancia (docs/spec/01-nucleo.md, RF-NUC-18). Orden de bloqueo: administradores →
// segundo factor → cuenta → sesiones, enlaces, emparejamientos, invitaciones, dispositivos y claves. Ningún
// enlace ni su token sale de aquí más que en la respuesta que lo entrega.

type Trx = Transaction<DB>;
type Revoked = AdminUserUpdateOutput["revoked"];

const NOTHING_REVOKED: Revoked = { sessions: 0, devices: 0, apiKeys: 0 };
const UNIQUE_VIOLATION = "23505";
const EMAIL_INDEX = "core_user_email_key";

const emailTaken = () => new PolicyError("EMAIL_TAKEN", "Ya hay una cuenta con ese correo");
const userDisabled = () => new PolicyError("USER_DISABLED", "La cuenta está desactivada");

async function limitLinks(byUserId: string, now: Date): Promise<void> {
  const verdict = await consumeRateLimit(`admin-password-link:${byUserId}`, ADMIN_PASSWORD_LINK_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
}

const toLink = (created: { token: string; expiresAt: Date }): AdminPasswordLink => ({
  url: passwordResetLink(adminConfig().publicUrl, created.token),
  expiresAt: instantFromDb(created.expiresAt),
});

export async function listAdminUsers(call: AdminCall, input: AdminUserListInput): Promise<{ items: AdminUser[]; nextCursor: string | null }> {
  const byUserId = await requireInstanceAdmin(call.actor);
  return readAdminUsers(getRootDb(), input, { byUserId, now: call.now });
}

export async function getAdminUser(call: AdminCall, userId: string): Promise<AdminUser> {
  const byUserId = await requireInstanceAdmin(call.actor);
  return readAdminUser(getRootDb(), userId, { byUserId, now: call.now });
}

/**
 * Crea una cuenta sin contraseña, con su hogar `PERSONAL` como en el registro, y el enlace de un
 * solo uso para fijarla. Todo o nada. Aquí sí se dice que el correo ya tiene cuenta: quien
 * administra las ve todas.
 */
export async function createAdminUser(call: ConfirmableCall, input: AdminUserCreateInput): Promise<AdminUserCreated> {
  const byUserId = await requireConfirmedAdmin(call);
  const { now } = call;
  await limitLinks(byUserId, now);
  const { defaults, descriptors, lifecycle, personalHouseholdName, ...config } = adminConfig();
  const disabledModules = config.disabledModules as readonly ModuleId[];
  const userId = createId();
  const locale = input.locale ?? defaults.locale;
  try {
    return await confirmedTransaction(call, byUserId, async (trx) => {
      if (await trx.selectFrom("core_user").select("id").where("email", "=", input.email).executeTakeFirst()) throw emailTaken();
      await insertUser(trx, { userId, name: input.name, email: input.email, locale, isInstanceAdmin: false, now });
      await insertOwnedHousehold(trx, {
        id: createId(),
        name: personalHouseholdName,
        type: "PERSONAL",
        timezone: defaults.timezone,
        currency: defaults.currency,
        locale,
        modules: initialModules(descriptors, "PERSONAL", disabledModules),
        owner: { userId, displayName: input.name },
        actor: { kind: "user", userId, deviceId: null },
        descriptors,
        disabledModules,
        lifecycle,
        now,
      });
      const link = await issuePasswordReset(trx, userId, { now, ttlMs: FIRST_PASSWORD_TTL_MS });
      await recordAdminEvent(trx, { kind: "admin.userCreated", userId, byUserId, ip: call.clientIp, now });
      return { user: await readAdminUser(trx, userId, { byUserId, now }), link: toLink(link) };
    });
  } catch (error) {
    const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
    // Un registro con el mismo correo, a la vez.
    if (code === UNIQUE_VIOLATION && constraint === EMAIL_INDEX) throw emailTaken();
    throw error;
  }
}

/** Enlace de un solo uso: 24 horas si la cuenta aún no tiene con qué entrar; si no, 1 hora. Anula los anteriores. */
export async function createAdminResetLink(call: ConfirmableCall, userId: string): Promise<AdminPasswordLink> {
  const byUserId = await requireConfirmedAdmin(call);
  const { now } = call;
  await limitLinks(byUserId, now);
  return confirmedTransaction(call, byUserId, async (trx) => {
    const target = await lockUser(trx, userId);
    if (!target || target.isGuest) throw userNotFound();
    if (target.disabledAt !== null) throw userDisabled();
    const { pendingPassword } = await readAdminUser(trx, userId, { byUserId, now });
    const link = await issuePasswordReset(trx, userId, { now, ttlMs: pendingPassword ? FIRST_PASSWORD_TTL_MS : PASSWORD_RESET_TTL_MS });
    await recordAdminEvent(trx, { kind: "admin.resetLinkCreated", userId, byUserId, ip: call.clientIp, now });
    await notifyAccountOwner(trx, "adminPasswordLink", { userId, byUserId, now });
    return toLink(link);
  });
}

/** Corta TODO con lo que una cuenta entra o podría volver a entrar, salvo su contraseña y su segundo factor. */
async function cutAccess(trx: Trx, userId: string, call: Pick<AdminCall, "now" | "clientIp">, reason: "USER_DISABLED" | "PASSWORD_RESET" = "USER_DISABLED"): Promise<Revoked> {
  const options = { reason, now: call.now, ip: call.clientIp };
  const sessions = await trx.deleteFrom("core_session").where("userId", "=", userId).returning("id").execute();
  await deletePasswordResets(trx, userId);
  await cancelEmailLinks(trx, userId);
  await deletePendingChallenges(trx, userId);
  await deletePendingPairings(trx, userId);
  await revokeUserInvites(trx, userId, call.now);
  const devices = await revokeUserDevices(trx, userId, options);
  const apiKeys = await revokeUserApiKeys(trx, userId, options);
  return { sessions: sessions.length, devices, apiKeys };
}

/**
 * `fogarr user set-email`: la salida de quien ha perdido la cuenta porque otra persona le cambió el correo, y la
 * de una instancia sin correo (RF-NUC-177). Corta todos los accesos, también los enlaces pendientes, para que
 * quien la tuviera no pueda recuperarla. La contraseña no se toca: después se genera un enlace. El correo
 * queda sin verificar. `null`: no hay ninguna cuenta con el actual.
 */
export async function setEmailByAddress(current: string, next: string, options: { now: Date }): Promise<{ revoked: Revoked; disabled: boolean } | null> {
  const { now } = options;
  try {
    return await getRootDb()
      .transaction()
      .execute(async (trx) => {
        const found = await trx.selectFrom("core_user").select("id").where("email", "=", current).where("isGuest", "=", false).executeTakeFirst();
        const user = found && (await lockUser(trx, found.id));
        if (!user) return null;
        const changed = await trx
          .updateTable("core_user")
          .set({ email: next, emailVerified: false, updatedAt: now })
          .where("id", "=", user.id)
          // Cambiado mientras se esperaba el bloqueo: ya no es la cuenta que se ha pedido.
          .where("email", "=", current)
          .returning("id")
          .executeTakeFirst();
        if (!changed) return null;
        const revoked = await cutAccess(trx, user.id, { now, clientIp: null }, "PASSWORD_RESET");
        await trx.insertInto("core_security_event").values({ id: createId(), userId: user.id, kind: "email.changed", ip: null, detail: jsonb({ by: "cli" }), createdAt: now }).execute();
        return { revoked, disabled: user.disabledAt !== null };
      });
  } catch (error) {
    const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
    if (code === UNIQUE_VIOLATION && constraint === EMAIL_INDEX) throw emailTaken();
    throw error;
  }
}

/**
 * ¿Queda, sin esa cuenta, algún administrador activo que ya tenga con qué entrar? Quien aún no ha usado
 * su enlace no cuenta, porque puede caducar.
 */
export async function hasAnotherAdmin(db: Kysely<DB>, userId: string): Promise<boolean> {
  const other = await db
    .selectFrom("core_user")
    .select("id")
    .where("isInstanceAdmin", "=", true)
    .where("disabledAt", "is", null)
    .where("isGuest", "=", false)
    .where("id", "!=", userId)
    .where((eb) => canSignIn(eb, adminConfig().ssoIssuer))
    .limit(1)
    .executeTakeFirst();
  return other !== undefined;
}

/**
 * 409 si, sin esa cuenta, no queda quien administre la instancia. Con el bloqueo de administradores tomado.
 * También lo usa quien borra su propia cuenta (`@/core/account`).
 */
export async function assertAnotherAdmin(trx: Trx, userId: string): Promise<void> {
  if (!(await hasAnotherAdmin(trx, userId))) throw new PolicyError("LAST_ADMIN", "Tiene que quedar al menos un administrador activo");
}

/**
 * Aplica UN cambio. Repetirlo cuando ya está hecho no cambia, anota ni avisa de nada. Desactivar no
 * toca los hogares de la persona ni sus datos. Reactivar vuelve a cortar los accesos: algo creado
 * justo mientras se desactivaba no puede revivir.
 */
export async function updateAdminUser(call: ConfirmableCall, userId: string, input: AdminUserUpdateInput): Promise<AdminUserUpdateOutput> {
  const byUserId = await requireConfirmedAdmin(call);
  const { now } = call;
  return confirmedTransaction(call, byUserId, async (trx) => {
    const record = (kind: AdminEventKind) => recordAdminEvent(trx, { kind, userId, byUserId, ip: call.clientIp, now });
    const finish = async (revoked: Revoked = NOTHING_REVOKED) => ({ user: await readAdminUser(trx, userId, { byUserId, now }), revoked });

    if (input.removeTwoFactor) {
      // Sin bloquear antes la cuenta: el segundo factor se bloquea primero.
      await readAdminUser(trx, userId, { byUserId, now });
      const { wasEnabled, closedSessions } = await removeTwoFactor(trx, userId, { by: "admin", ip: call.clientIp, now });
      if (!wasEnabled) return finish();
      await record("admin.twoFactorRemoved");
      await notifyAccountOwner(trx, "adminTwoFactorRemoved", { userId, byUserId, now });
      return finish({ ...NOTHING_REVOKED, sessions: closedSessions });
    }

    const target = await lockUser(trx, userId);
    if (!target || target.isGuest) throw userNotFound();
    const isDisabled = target.disabledAt !== null;
    const update = (values: { disabledAt: Date | null } | { isInstanceAdmin: boolean } | { chatProfile: string | null }) =>
      trx.updateTable("core_user").set({ ...values, updatedAt: now }).where("id", "=", userId).execute();

    if (input.chatProfile !== undefined) {
      const chatProfile = input.chatProfile;
      const current = await trx.selectFrom("core_user").select("chatProfile").where("id", "=", userId).executeTakeFirstOrThrow();
      // Quitarlo se puede siempre; asignarlo, solo si sirve de algo.
      if (chatProfile !== null && !isChatActive()) throw new FeatureDisabledError("Esta instancia no envía avisos a Hermes");
      if (current.chatProfile === chatProfile) return finish();
      // Las escrituras de administración van de una en una (`lockInstanceAdmins`): nadie lo ocupa entre mirar y escribir.
      if (chatProfile !== null && (await trx.selectFrom("core_user").select("id").where("chatProfile", "=", chatProfile).executeTakeFirst())) {
        throw new PolicyError("CHAT_PROFILE_TAKEN", "Otra cuenta ya usa ese perfil");
      }
      await update({ chatProfile });
      await record("admin.chatProfileSet");
      // Sus avisos salen ahora por otro sitio, que elige otra persona: tiene que saberlo.
      await notifyAccountOwner(trx, "adminChatProfileChanged", { userId, byUserId, now });
      return finish();
    }

    if (input.disabled === true) {
      if (userId === byUserId) throw new PolicyError("CANNOT_DISABLE_SELF", "No puedes desactivar tu propia cuenta");
      if (isDisabled) return finish();
      if (target.isInstanceAdmin) await assertAnotherAdmin(trx, userId);
      await update({ disabledAt: now });
      const revoked = await cutAccess(trx, userId, call);
      await record("admin.userDisabled");
      return finish(revoked);
    }
    if (input.disabled === false) {
      if (!isDisabled) return finish();
      const revoked = await cutAccess(trx, userId, call);
      await update({ disabledAt: null });
      await record("admin.userEnabled");
      await notifyAccountOwner(trx, "adminAccountEnabled", { userId, byUserId, now });
      return finish(revoked);
    }
    if (input.isInstanceAdmin === true) {
      if (isDisabled) throw userDisabled();
      if (target.isInstanceAdmin) return finish();
      await update({ isInstanceAdmin: true });
      await record("admin.adminGranted");
      return finish();
    }
    if (input.isInstanceAdmin === false) {
      if (!target.isInstanceAdmin) return finish();
      await assertAnotherAdmin(trx, userId);
      await update({ isInstanceAdmin: false });
      // Si vuelve a administrar en la misma sesión, tendrá que confirmar otra vez.
      await trx.updateTable("core_session").set({ adminConfirmedAt: null }).where("userId", "=", userId).execute();
      await record("admin.adminRevoked");
    }
    return finish();
  });
}
