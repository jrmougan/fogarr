import type { SsoUnlinkInput, SsoUnlinkOutput } from "@fogarr/core/contract";
import type { Locale } from "@fogarr/core/i18n";
import { DeniedError, ForbiddenError, initialModules, PolicyError, RateLimitedError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { SSO_PROVIDER_ID, type ProvisionSsoAccount } from "@/core/auth";
import { getRootDb } from "@/core/db/root";
import { insertOwnedHousehold, type ModuleSetup } from "@/core/households";
import { isWebSession, type Actor } from "@/core/kernel";
import { consumeRateLimit, TWO_FACTOR_MANAGE_RULE } from "@/core/rate-limit";
import { insertUser } from "./accounts";

export interface SsoProvisionOptions extends ModuleSetup {
  /** Nombre del hogar personal, ya traducido («Personal»). */
  personalHouseholdName: string;
  defaults: { timezone: string; currency: string; locale: Locale };
  now(): Date;
}

/** Código de PostgreSQL de una violación de índice único. */
const UNIQUE_VIOLATION = "23505";
/** El mismo tope que en el registro. */
const NAME_MAX_LENGTH = 60;

/**
 * Nombre para la cuenta nueva: el del proveedor (texto ajeno: sin caracteres de control ni de
 * formato y acotado como en el registro) o, si no da uno utilizable, la parte local del correo.
 */
export function ssoAccountName(name: string | null, email: string): string {
  const clean = (text: string) =>
    text
      .replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, NAME_MAX_LENGTH)
      // El corte puede dejar medio carácter al final.
      .replace(/[\uD800-\uDBFF]$/, "")
      .trim();
  return clean(name ?? "") || clean(email.split("@")[0] ?? "") || clean(email);
}

/**
 * Qué cuenta corresponde a una identidad del proveedor de SSO que ENTRA (RF-NUC-16).
 *
 *  - Ya vinculada (por emisor y `sub`, nunca por correo): el correo de su cuenta.
 *  - Sin vincular: solo se crea una con el alta automática activada (que ya exige
 *    `FOGARR_REGISTRATION=open`, RF-NUC-10), con el correo verificado por el proveedor, si nadie
 *    lo usa y si la instancia ya tiene algún usuario: la primera cuenta es la del asistente.
 *    Nace como en el registro (usuario y hogar `PERSONAL`, en una transacción), sin contraseña y
 *    nunca como administradora.
 *  - Si no procede, `null`. Una cuenta existente con ese correo NO se vincula aquí.
 */
export function createSsoProvisioner(options: SsoProvisionOptions): ProvisionSsoAccount {
  const linkedEmail = async (accountId: string) => {
    const owner = await getRootDb()
      .selectFrom("core_account as a")
      .innerJoin("core_user as u", "u.id", "a.userId")
      .select("u.email")
      .where("a.providerId", "=", SSO_PROVIDER_ID)
      .where("a.accountId", "=", accountId)
      .executeTakeFirst();
    return owner?.email ? { email: owner.email } : null;
  };

  return async (identity, { autoRegister }) => {
    const linked = await linkedEmail(identity.accountId);
    if (linked) return linked;
    const { email, accountId } = identity;
    if (!autoRegister || !identity.emailVerified || !email) return null;

    const now = options.now();
    const { defaults } = options;
    const name = ssoAccountName(identity.name, email);
    const userId = createId();
    try {
      const created = await getRootDb()
        .transaction()
        .execute(async (trx) => {
          if (!(await trx.selectFrom("core_user").select("id").limit(1).executeTakeFirst())) return null;
          if (await trx.selectFrom("core_user").select("id").where("email", "=", email).executeTakeFirst()) return null;
          await insertUser(trx, { userId, name, email, emailVerified: true, locale: defaults.locale, isInstanceAdmin: false, now });
          await trx
            .insertInto("core_account")
            .values({ id: createId(), userId, accountId, providerId: SSO_PROVIDER_ID, createdAt: now, updatedAt: now })
            .execute();
          await insertOwnedHousehold(trx, {
            id: createId(),
            name: options.personalHouseholdName,
            type: "PERSONAL",
            timezone: defaults.timezone,
            currency: defaults.currency,
            locale: defaults.locale,
            modules: initialModules(options.descriptors, "PERSONAL", options.disabledModules),
            owner: { userId, displayName: name },
            actor: { kind: "user", userId, deviceId: null },
            descriptors: options.descriptors,
            disabledModules: options.disabledModules,
            lifecycle: options.lifecycle,
            now,
          });
          return { email };
        });
      if (created) return created;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== UNIQUE_VIOLATION) throw error;
    }
    // El correo ya es de alguien: quizá de esta misma identidad, creada a la vez desde otra pestaña.
    return linkedEmail(accountId);
  };
}

export interface UnlinkSsoOptions {
  verifyPassword(hash: string, password: string): Promise<boolean>;
  clientIp: string | null;
  now: Date;
}

/**
 * Quita el vínculo de MI cuenta con el proveedor (`contract.core.sso.unlink`, RF-NUC-16). Solo con
 * sesión web y la contraseña actual; cada intento cuenta para el mismo límite por usuario que la
 * gestión del segundo factor. Una cuenta sin contraseña no puede: se quedaría sin forma de entrar.
 */
export async function unlinkSso(actor: Actor, input: SsoUnlinkInput, options: UnlinkSsoOptions): Promise<SsoUnlinkOutput> {
  const { userId } = actor;
  const { now } = options;
  if (!isWebSession(actor) || !userId) throw new ForbiddenError("Desvincular el SSO exige una sesión web");
  const verdict = await consumeRateLimit(`two-factor-manage:${userId}`, TWO_FACTOR_MANAGE_RULE, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });

  const root = getRootDb();
  const credential = await root
    .selectFrom("core_account")
    .select("password")
    .where("userId", "=", userId)
    .where("providerId", "=", "credential")
    .executeTakeFirst();
  if (!credential?.password) throw new PolicyError("PASSWORD_NOT_SET", "La cuenta no tiene contraseña");
  if (!(await options.verifyPassword(credential.password, input.password))) throw new DeniedError("PASSWORD_INCORRECT", "La contraseña actual no es correcta");

  await root.transaction().execute(async (trx) => {
    const removed = await trx.deleteFrom("core_account").where("userId", "=", userId).where("providerId", "=", SSO_PROVIDER_ID).returning("id").execute();
    if (removed.length === 0) throw new PolicyError("SSO_NOT_LINKED", "La cuenta no está vinculada");
    await trx
      .insertInto("core_security_event")
      .values({ id: createId(), userId, kind: "sso.unlinked", ip: options.clientIp, createdAt: now })
      .execute();
  });
  return { unlinked: true };
}
