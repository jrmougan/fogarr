import { sql, type ExpressionBuilder, type Kysely } from "kysely";
import type { AdminUser, AdminUserListInput } from "@fogarr/core/contract";
import { NotFoundError } from "@fogarr/core/kernel";
import { accountIdOf, SSO_PROVIDER_ID } from "@/core/auth";
import { instantFromDb, keysetPage, toPage, type DB } from "@/core/db";
import { isChatActive } from "@/core/notifications";
import { adminConfig } from "./config";

export const userNotFound = () => new NotFoundError("Usuario no encontrado");

/** La cuenta ya tiene con qué entrar: contraseña fijada o vínculo con el SSO configurado HOY. */
export function canSignIn(eb: ExpressionBuilder<DB, "core_user">, ssoIssuer: string | null) {
  return eb.exists(
    eb
      .selectFrom("core_account as a")
      .select("a.id")
      .whereRef("a.userId", "=", "core_user.id")
      .where((or) => 
        or.or([
          or("a.password", "is not", null),
          ...(ssoIssuer === null ? [] : [or.and([or("a.providerId", "=", SSO_PROVIDER_ID), sql<boolean>`starts_with("a"."accountId", ${accountIdOf(ssoIssuer, "")})`])]),
        ]),
      ),
  );
}

/** Cuentas con sus recuentos, en UNA consulta. Los invitados no son cuentas que se administren. */
function userQuery(db: Kysely<DB>, now: Date) {
  return db
    .selectFrom("core_user")
    .select([
      "core_user.id",
      "core_user.name",
      "core_user.email",
      "core_user.createdAt",
      "core_user.lastSeenAt",
      "core_user.disabledAt",
      "core_user.isInstanceAdmin",
      "core_user.twoFactorEnabled",
      "core_user.chatProfile",
    ])
    .select((eb) => [
      eb.exists(eb.selectFrom("core_two_factor as f").select("f.id").whereRef("f.userId", "=", "core_user.id").where("f.verified", "=", true)).as("hasFactor"),
      canSignIn(eb, adminConfig().ssoIssuer).as("canSignIn"),
      eb
        .selectFrom("core_member as m")
        .innerJoin("core_household as h", "h.id", "m.householdId")
        .select(sql<number>`count(*)::int`.as("count"))
        .whereRef("m.userId", "=", "core_user.id")
        .where("m.status", "=", "ACTIVE")
        .where("h.type", "!=", "PERSONAL")
        .where("h.removalDueAt", "is", null)
        .as("householdCount"),
      eb
        .selectFrom("core_member as m")
        .innerJoin("core_household as h", "h.id", "m.householdId")
        .select(sql<number>`count(*)::int`.as("count"))
        .whereRef("m.userId", "=", "core_user.id")
        .where("m.status", "=", "ACTIVE")
        .where("m.role", "=", "OWNER")
        .where("h.type", "!=", "PERSONAL")
        .where("h.status", "!=", "ARCHIVED")
        .where("h.removalDueAt", "is", null)
        .where(({ exists, selectFrom }) =>
          exists(
            selectFrom("core_member as other")
              .select("other.id")
              .whereRef("other.householdId", "=", "m.householdId")
              .whereRef("other.id", "!=", "m.id")
              .where("other.status", "=", "ACTIVE")
              .where("other.userId", "is not", null),
          ),
        )
        // Otro propietario con la cuenta desactivada no puede hacerse cargo: no cuenta.
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom("core_member as owner")
                .innerJoin("core_user as ownerUser", "ownerUser.id", "owner.userId")
                .select("owner.id")
                .whereRef("owner.householdId", "=", "m.householdId")
                .whereRef("owner.id", "!=", "m.id")
                .where("owner.status", "=", "ACTIVE")
                .where("owner.role", "=", "OWNER")
                .where("ownerUser.disabledAt", "is", null),
            ),
          ),
        )
        .as("soleOwnerCount"),
      eb
        .selectFrom("core_device as d")
        .select(sql<number>`count(*)::int`.as("count"))
        .whereRef("d.userId", "=", "core_user.id")
        .where("d.revokedAt", "is", null)
        .as("deviceCount"),
      eb
        .selectFrom("core_api_key as k")
        .select(sql<number>`count(*)::int`.as("count"))
        .whereRef("k.userId", "=", "core_user.id")
        .where("k.revokedAt", "is", null)
        .where("k.expiresAt", ">", now)
        .as("apiKeyCount"),
    ])
    .where("core_user.isGuest", "=", false);
}

type UserRow = Awaited<ReturnType<ReturnType<typeof userQuery>["execute"]>>[number];

function toAdminUser(row: UserRow, byUserId: string): AdminUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: instantFromDb(row.createdAt),
    lastSeenAt: instantFromDb(row.lastSeenAt),
    disabledAt: instantFromDb(row.disabledAt),
    isInstanceAdmin: row.isInstanceAdmin,
    // Si las dos marcas discreparan, se enseña activo: así quien administra puede quitarlo.
    twoFactorEnabled: row.twoFactorEnabled || Boolean(row.hasFactor),
    pendingPassword: !row.canSignIn,
    householdCount: row.householdCount ?? 0,
    soleOwnerCount: row.soleOwnerCount ?? 0,
    deviceCount: row.deviceCount ?? 0,
    apiKeyCount: row.apiKeyCount ?? 0,
    isSelf: row.id === byUserId,
    ...(isChatActive() ? { chatProfile: row.chatProfile } : {}),
  };
}

export async function readAdminUser(db: Kysely<DB>, userId: string, options: { byUserId: string; now: Date }): Promise<AdminUser> {
  const row = await userQuery(db, options.now).where("core_user.id", "=", userId).executeTakeFirst();
  if (!row) throw userNotFound();
  return toAdminUser(row, options.byUserId);
}

export async function readAdminUsers(db: Kysely<DB>, input: AdminUserListInput, options: { byUserId: string; now: Date }): Promise<{ items: AdminUser[]; nextCursor: string | null }> {
  let query = userQuery(db, options.now);
  if (input.q) {
    // `%`, `_` y `\` se buscan como texto.
    const pattern = `%${input.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    query = query.where((eb) => eb.or([eb("core_user.name", "ilike", pattern), eb("core_user.email", "ilike", pattern)]));
  }
  const rows = await keysetPage(query, {
    table: "core_user",
    orderBy: [
      { column: "name", direction: "asc" },
      { column: "id", direction: "asc" },
    ],
    query: input,
  }).execute();
  return toPage(rows, input, (row) => toAdminUser(row, options.byUserId));
}
