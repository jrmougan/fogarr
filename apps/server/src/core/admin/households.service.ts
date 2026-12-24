import { sql, type Kysely } from "kysely";
import { jsonObjectFrom } from "kysely/helpers/postgres";
import type { AdminHousehold, Page } from "@fogarr/core/contract";
import { NotFoundError } from "@fogarr/core/kernel";
import { instantFromDb, keysetPage, sumInt, toPage, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { recordAdminEvent, requireInstanceAdmin } from "@/core/instance";
import type { AdminCall } from "./config";

// `/admin/households` (docs/spec/01-nucleo.md, RF-NUC-68): metadatos y sumas, nada de su contenido.

function householdRows(db: Kysely<DB>) {
  return db
    .selectFrom("core_household")
    .select(["id", "name", "type", "status", "attachmentQuotaMb", "createdAt", "removalDueAt"])
    .select((eb) => [
      eb
        .selectFrom("core_member")
        .whereRef("core_member.householdId", "=", "core_household.id")
        .where("core_member.status", "=", "ACTIVE")
        .select(sql<number>`count(*)::int`.as("count"))
        .as("memberCount"),
      eb
        .selectFrom("core_attachment")
        .whereRef("core_attachment.householdId", "=", "core_household.id")
        .where("core_attachment.deletedAt", "is", null)
        .select((inner) => sumInt(inner, "core_attachment.sizeBytes").as("bytes"))
        .as("attachmentBytes"),
      jsonObjectFrom(
        eb
          .selectFrom("core_member")
          .innerJoin("core_user", "core_user.id", "core_member.userId")
          .whereRef("core_member.householdId", "=", "core_household.id")
          .where("core_household.type", "=", "PERSONAL")
          .where("core_member.role", "=", "OWNER")
          .select(["core_user.id as userId", "core_user.name as name"])
          .orderBy("core_member.id")
          .limit(1),
      ).as("personalOf"),
    ]);
}

type HouseholdRow = Awaited<ReturnType<ReturnType<typeof householdRows>["execute"]>>[number];

const toAdminHousehold = (row: HouseholdRow): AdminHousehold => ({
  id: row.id,
  name: row.name,
  type: row.type,
  status: row.status,
  memberCount: row.memberCount ?? 0,
  attachmentBytes: row.attachmentBytes ?? 0,
  attachmentQuotaMb: row.attachmentQuotaMb,
  createdAt: instantFromDb(row.createdAt),
  personalOf: row.personalOf,
  removalDueAt: instantFromDb(row.removalDueAt),
});

export async function listAdminHouseholds(call: AdminCall, input: { cursor?: string | undefined; limit?: number | undefined }): Promise<Page<AdminHousehold>> {
  await requireInstanceAdmin(call.actor);
  const rows = await keysetPage(householdRows(getRootDb()), {
    table: "core_household",
    orderBy: [
      { column: "createdAt", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();
  return toPage(rows, input, toAdminHousehold);
}

/** Fija o quita la cuota de adjuntos de un hogar (RF-NUC-77). No borra nada: solo frena las subidas nuevas. */
export async function updateAdminHousehold(call: AdminCall, householdId: string, input: { attachmentQuotaMb: number | null }): Promise<AdminHousehold> {
  const byUserId = await requireInstanceAdmin(call.actor);
  const quotaMb = input.attachmentQuotaMb;
  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      const current = await trx.selectFrom("core_household").select("attachmentQuotaMb").where("id", "=", householdId).forUpdate().executeTakeFirst();
      if (!current) throw new NotFoundError("Hogar no encontrado");
      if (current.attachmentQuotaMb !== quotaMb) {
        await trx.updateTable("core_household").set({ attachmentQuotaMb: quotaMb, updatedAt: call.now }).where("id", "=", householdId).execute();
        await recordAdminEvent(trx, { kind: "admin.householdQuotaSet", userId: byUserId, byUserId, ip: call.clientIp, detail: { householdId, quotaMb }, now: call.now });
      }
      return toAdminHousehold(await householdRows(trx).where("core_household.id", "=", householdId).executeTakeFirstOrThrow());
    });
}
