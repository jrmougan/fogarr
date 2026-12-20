import type { Transaction } from "kysely";
import type { HouseholdType, ModuleId } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { tenantDb, type DB } from "@/core/db";
import { emitFrom } from "@/core/events";

// ÚNICO camino por el que nace una cuenta: lo usan el asistente de instalación (RF-NUC-02), el
// registro (RF-NUC-10) y el alta automática por SSO (RF-NUC-16). Better Auth no crea usuarios
// (`disableSignUp`).

export interface NewUser {
  userId: string;
  name: string;
  /** Ya normalizado: sin espacios y en minúsculas. */
  email: string;
  /** Solo si lo ha confirmado un proveedor de SSO. */
  emailVerified?: boolean;
  locale: string;
  isInstanceAdmin: boolean;
  now: Date;
}

export interface NewUserAccount extends NewUser {
  /** Hash scrypt de la contraseña (`hashPassword` de `@/core/auth`). */
  passwordHash: string;
}

/** Inserta SOLO el usuario: quien llama inserta también con qué entra. */
export async function insertUser(trx: Transaction<DB>, account: NewUser): Promise<void> {
  const { userId, now } = account;
  await trx
    .insertInto("core_user")
    .values({
      id: userId,
      name: account.name,
      email: account.email,
      emailVerified: account.emailVerified ?? false,
      locale: account.locale,
      isInstanceAdmin: account.isInstanceAdmin,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
}

/** Inserta el usuario y su cuenta de acceso con la forma de Better Auth (proveedor `credential`). */
export async function insertUserAccount(trx: Transaction<DB>, account: NewUserAccount): Promise<void> {
  const { userId, now } = account;
  await insertUser(trx, account);
  await trx
    .insertInto("core_account")
    .values({
      id: createId(),
      userId,
      // `accountId` = usuario: lo que Better Auth espera de una cuenta `credential`.
      accountId: userId,
      providerId: "credential",
      password: account.passwordHash,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
}

export interface NewOwnedHousehold {
  id: string;
  name: string;
  type: HouseholdType;
  timezone: string;
  currency: string;
  locale: string;
  modules: readonly ModuleId[];
  owner: { userId: string; displayName: string };
  /** Si se indica, se emite además `core.member.joined` para el propietario con esa vía. */
  via?: "setup";
  now: Date;
}

/**
 * Inserta un hogar con su creador como `OWNER` activo y sus módulos iniciales, y emite
 * `core.household.created` en la misma transacción (RF-NUC-21). Con `via`, emite además
 * `core.member.joined` para el propietario (el asistente: `setup`). Devuelve el `id` del miembro.
 */
export async function insertOwnedHousehold(trx: Transaction<DB>, household: NewOwnedHousehold): Promise<string> {
  const { id, now, owner } = household;
  const memberId = createId();
  await trx
    .insertInto("core_household")
    .values({
      id,
      name: household.name,
      type: household.type,
      timezone: household.timezone,
      currency: household.currency,
      locale: household.locale,
      createdByUserId: owner.userId,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  await trx
    .insertInto("core_member")
    .values({
      id: memberId,
      householdId: id,
      userId: owner.userId,
      displayName: owner.displayName,
      role: "OWNER",
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  if (household.modules.length > 0) {
    await trx
      .insertInto("core_household_module")
      .values(household.modules.map((moduleId) => ({ householdId: id, moduleId, enabled: true, enabledAt: now })))
      .execute();
  }
  const source = { householdId: id, db: tenantDb(trx, id), actor: { kind: "user", memberId }, now } as const;
  await emitFrom(source, "core.household.created", { householdId: id, type: household.type }, { ref: { moduleId: "core", entityType: "household", entityId: id } });
  if (household.via) {
    await emitFrom(
      source,
      "core.member.joined",
      { memberId, role: "OWNER", via: household.via },
      { ref: { moduleId: "core", entityType: "member", entityId: memberId }, summaryParams: { name: { member: memberId } } },
    );
  }
  return memberId;
}
