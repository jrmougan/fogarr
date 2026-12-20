import type { Transaction } from "kysely";
import { createId } from "@fogarr/core/lib/ids";
import type { DB } from "@/core/db";

// ÚNICO camino por el que nace una cuenta con contraseña: lo usan el asistente de instalación
// (RF-NUC-02) y el registro (RF-NUC-10). Better Auth no crea usuarios (`disableSignUp`).

export interface NewUserAccount {
  userId: string;
  name: string;
  /** Ya normalizado: sin espacios y en minúsculas. */
  email: string;
  locale: string;
  /** Hash scrypt de la contraseña (`hashPassword` de `@/core/auth`). */
  passwordHash: string;
  isInstanceAdmin: boolean;
  now: Date;
}

/** Inserta el usuario y su cuenta de acceso con la forma de Better Auth (proveedor `credential`). */
export async function insertUserAccount(trx: Transaction<DB>, account: NewUserAccount): Promise<void> {
  const { userId, now } = account;
  await trx
    .insertInto("core_user")
    .values({
      id: userId,
      name: account.name,
      email: account.email,
      locale: account.locale,
      isInstanceAdmin: account.isInstanceAdmin,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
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
