import type { Transaction } from "kysely";
import { createId } from "@fogarr/core/lib/ids";
import type { DB } from "@/core/db";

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
