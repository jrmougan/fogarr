import type { WeightEntry } from "@fogarr/module-pets/domain/types";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { DEFAULT_PAGE_LIMIT, type PageQuery } from "@fogarr/core/contract";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { canDeleteRecord, doneDay, lockCurrentPet, lockPet, readPet, refOf, requireDeleteRecord, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { invalid, notFound } from "./errors";

// Pesajes, en gramos (RF-MAS-06). El de una visita es de la visita: se crea, cambia y borra con ella.

const weightQuery = (db: TenantDb) => db.selectFrom("pets_weight_entry").selectAll();
type WeightRow = Awaited<ReturnType<ReturnType<typeof weightQuery>["executeTakeFirstOrThrow"]>>;

const LATEST_FIRST = [
  { column: "measuredOn", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

/** `previous`: el pesaje anterior, si lo hay. */
const toWeight = (ctx: HouseholdContext, row: WeightRow, previous: WeightRow | undefined): WeightEntry => ({
  id: row.id,
  petId: row.petId,
  measuredOn: row.measuredOn,
  weightGrams: row.weightGrams,
  changeGrams: previous === undefined ? null : row.weightGrams - previous.weightGrams,
  visitId: row.visitId,
  notes: row.notes,
  recordedByMemberId: row.recordedByMemberId,
  createdAt: row.createdAt.toISOString(),
  canDelete: row.visitId === null && canDeleteRecord(ctx, row.recordedByMemberId),
});

export async function listWeights(ctx: HouseholdContext, input: In["weights"]["list"] & PageQuery, _t: Translate): Promise<Out["weights"]["list"]> {
  requirePermission(ctx, "pets.pet.read");
  const pet = await readPet(ctx, input.petId);
  // Trae uno más que la página: es el anterior del último.
  const rows = await keysetPage(weightQuery(ctx.db).where("petId", "=", pet.id), { table: "pets_weight_entry", orderBy: LATEST_FIRST, query: input }).execute();
  const { nextCursor } = toPage(rows, input, (row) => row);
  return { items: rows.slice(0, input.limit ?? DEFAULT_PAGE_LIMIT).map((row, index) => toWeight(ctx, row, rows[index + 1])), nextCursor };
}

/** Último pesaje de cada mascota, en una consulta. */
export async function latestWeights(db: TenantDb, petIds: readonly string[]): Promise<Map<string, { weightGrams: number; measuredOn: PlainDate }>> {
  if (petIds.length === 0) return new Map();
  const rows = await db
    .selectFrom("pets_weight_entry")
    .distinctOn("petId")
    .select(["petId", "weightGrams", "measuredOn"])
    .where("petId", "in", [...petIds])
    .orderBy("petId")
    .orderBy("measuredOn", "desc")
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .execute();
  return new Map(rows.map(({ petId, ...weight }) => [petId, weight]));
}

const announce = (ctx: HouseholdContext, tx: TenantDb, petId: string, entry: Pick<WeightRow, "id" | "weightGrams" | "measuredOn">) =>
  emit(ctx, "pets.weight.recorded", { petId, weightEntryId: entry.id, weightGrams: entry.weightGrams, measuredOn: entry.measuredOn }, { tx, ref: refOf("pet", petId) });

async function insertWeight(ctx: HouseholdContext, tx: TenantDb, petId: string, fields: Pick<WeightRow, "weightGrams" | "measuredOn" | "visitId" | "notes">): Promise<WeightRow> {
  const row = await tx
    .insertInto("pets_weight_entry")
    .values({ id: createId(), petId, ...fields, recordedByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
    .returningAll()
    .executeTakeFirstOrThrow();
  await announce(ctx, tx, petId, row);
  return row;
}

export async function createWeight(ctx: HouseholdContext, input: In["weights"]["create"], _t: Translate): Promise<Out["weights"]["create"]> {
  requirePermission(ctx, "pets.weight.create");
  const measuredOn = doneDay(ctx, input.measuredOn, "measuredOn");
  return ctx.db.transaction(async (tx) => {
    const pet = await lockCurrentPet(tx, input.petId);
    const row = await insertWeight(ctx, tx, pet.id, { weightGrams: input.weightGrams, measuredOn, visitId: null, notes: input.notes ?? null });
    // El propio pesaje como cursor: lo que venga después es el anterior.
    const [previous] = await keysetPage(weightQuery(tx).where("petId", "=", pet.id), { table: "pets_weight_entry", orderBy: LATEST_FIRST, query: { cursor: row.id, limit: 1 } }).execute();
    return toWeight(ctx, row, previous);
  });
}

export async function removeWeight(ctx: HouseholdContext, input: In["weights"]["remove"], _t: Translate): Promise<Out["weights"]["remove"]> {
  requirePermission(ctx, "pets.health.delete");
  await ctx.db.transaction(async (tx) => {
    const find = async (): Promise<WeightRow> => {
      const row = await weightQuery(tx).where("id", "=", input.weightId).executeTakeFirst();
      if (!row) throw notFound("Pesaje");
      return row;
    };
    await lockPet(tx, (await find()).petId);
    const row = await find();
    requireDeleteRecord(ctx, row.recordedByMemberId);
    if (row.visitId !== null) throw invalid("weightId", "Este peso es de una visita: se cambia en ella");
    await tx.deleteFrom("pets_weight_entry").where("id", "=", row.id).execute();
  });
  return { id: input.weightId, deleted: true };
}

/**
 * Deja el pesaje de una visita como dice ella: `undefined` lo conserva (con la fecha de la visita) y `null`
 * lo borra. Con la mascota bloqueada. Devuelve si cambió algo.
 */
export async function setVisitWeight(ctx: HouseholdContext, tx: TenantDb, pet: Pick<PetRow, "id">, visit: { id: string; visitDate: PlainDate }, weightGrams: number | null | undefined): Promise<boolean> {
  const current = await weightQuery(tx).where("visitId", "=", visit.id).executeTakeFirst();
  const wanted = weightGrams === undefined ? (current?.weightGrams ?? null) : weightGrams;
  if (wanted === null) {
    if (current) await tx.deleteFrom("pets_weight_entry").where("id", "=", current.id).execute();
    return current !== undefined;
  }
  if (!current) {
    await insertWeight(ctx, tx, pet.id, { weightGrams: wanted, measuredOn: visit.visitDate, visitId: visit.id, notes: null });
    return true;
  }
  if (current.weightGrams === wanted && current.measuredOn === visit.visitDate) return false;
  await tx.updateTable("pets_weight_entry").set({ weightGrams: wanted, measuredOn: visit.visitDate, updatedAt: ctx.now }).where("id", "=", current.id).execute();
  if (current.weightGrams !== wanted) await announce(ctx, tx, pet.id, { id: current.id, weightGrams: wanted, measuredOn: visit.visitDate });
  return true;
}
