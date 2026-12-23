import type { Diet } from "@fogarr/module-pets/domain/types";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { PageQuery } from "@fogarr/core/contract";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { changedFields, lockCurrentPet, lockPet, readPet, todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { dietOverlap, invalid, notFound } from "./errors";
import { sent } from "./health-support";

// Dieta vigente e historial (RF-MAS-90). Los periodos de una mascota no se pisan y solo uno está abierto. Todo
// se comprueba con la mascota bloqueada; el índice único parcial es la última barrera.

const dietQuery = (db: TenantDb) => db.selectFrom("pets_diet").selectAll();
type DietRow = Awaited<ReturnType<ReturnType<typeof dietQuery>["executeTakeFirstOrThrow"]>>;

const LATEST_FIRST = [
  { column: "startDate", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

async function toDiets(ctx: HouseholdContext, rows: readonly DietRow[]): Promise<Diet[]> {
  const ids = ctx.can("pets.supply.read") ? [...new Set(rows.flatMap((row) => row.supplyId ?? []))] : [];
  const supplies = ids.length === 0 ? [] : await ctx.db.selectFrom("pets_supply").select(["id", "name"]).where("id", "in", ids).execute();
  return rows.map((row) => ({
    id: row.id,
    petId: row.petId,
    foodName: row.foodName,
    brand: row.brand,
    foodType: row.foodType,
    dailyAmountGrams: row.dailyAmountGrams,
    mealsPerDay: row.mealsPerDay,
    mealTimes: row.mealTimes,
    supplyId: row.supplyId,
    supplyName: supplies.find((supply) => supply.id === row.supplyId)?.name ?? null,
    startDate: row.startDate,
    endDate: row.endDate,
    notes: row.notes,
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: ctx.can("pets.supply.manage"),
    canDelete: ctx.can("pets.supply.manage"),
  }));
}

async function dietOf(db: TenantDb, id: string): Promise<DietRow> {
  const row = await dietQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Dieta");
  return row;
}
const detail = async (ctx: HouseholdContext, id: string): Promise<Diet> => (await toDiets(ctx, [await dietOf(ctx.db, id)]))[0] as Diet;

export async function listDiets(ctx: HouseholdContext, input: In["diets"]["list"] & PageQuery, _t: Translate): Promise<Out["diets"]["list"]> {
  requirePermission(ctx, "pets.pet.read");
  let query = dietQuery(ctx.db);
  if (input.petId !== undefined) query = query.where("petId", "=", (await readPet(ctx, input.petId)).id);
  const page = toPage(await keysetPage(query, { table: "pets_diet", orderBy: LATEST_FIRST, query: input }).execute(), input, (row) => row);
  return { items: await toDiets(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getDiet(ctx: HouseholdContext, input: In["diets"]["get"], _t: Translate): Promise<Out["diets"]["get"]> {
  requirePermission(ctx, "pets.pet.read");
  return detail(ctx, input.dietId);
}

/** El suministro tiene que ser de esa mascota o de todas; de otra, 404. Sujeto hasta el final: no puede cambiar de mascota entretanto. */
async function assertSupply(tx: TenantDb, petId: string, supplyId: string): Promise<void> {
  const supply = await tx.selectFrom("pets_supply").select("petId").where("id", "=", supplyId).forShare().executeTakeFirst();
  if (!supply || (supply.petId !== null && supply.petId !== petId)) throw notFound("Suministro");
}

/** Ninguna otra dieta de la mascota puede tener un día en común con ese periodo (`null`: sin fin). */
async function assertFree(tx: TenantDb, petId: string, period: { startDate: PlainDate; endDate: PlainDate | null }, except: string | null): Promise<void> {
  let query = tx
    .selectFrom("pets_diet")
    .select("id")
    .where("petId", "=", petId)
    .where((eb) => eb.or([eb("endDate", "is", null), eb("endDate", ">=", period.startDate)]));
  if (period.endDate !== null) query = query.where("startDate", "<=", period.endDate);
  if (except !== null) query = query.where("id", "<>", except);
  if (await query.limit(1).executeTakeFirst()) throw dietOverlap();
}

/** Una dieta nueva, sin fin: la vigente se cierra el día antes. */
export async function createDiet(ctx: HouseholdContext, input: In["diets"]["create"], _t: Translate): Promise<Out["diets"]["create"]> {
  requirePermission(ctx, "pets.supply.manage");
  const startDate = input.startDate ?? todayOf(ctx);
  return ctx.db.transaction(async (tx) => {
    const pet = await lockCurrentPet(tx, input.petId);
    if (input.supplyId != null) await assertSupply(tx, pet.id, input.supplyId);
    await tx
      .updateTable("pets_diet")
      .set({ endDate: addToPlainDate(startDate, { days: -1 }), updatedAt: ctx.now })
      .where("petId", "=", pet.id)
      .where("endDate", "is", null)
      .where("startDate", "<", startDate)
      .execute();
    // La vigente que empieza ese día o después sigue abierta: se pisan.
    await assertFree(tx, pet.id, { startDate, endDate: null }, null);
    const { id } = await tx
      .insertInto("pets_diet")
      .values({
        id: createId(),
        petId: pet.id,
        foodName: input.foodName,
        brand: input.brand ?? null,
        foodType: input.foodType,
        dailyAmountGrams: input.dailyAmountGrams ?? null,
        mealsPerDay: input.mealsPerDay ?? null,
        mealTimes: [...(input.mealTimes ?? [])].sort(),
        supplyId: input.supplyId ?? null,
        startDate,
        notes: input.notes ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return detail({ ...ctx, db: tx }, id);
  });
}

/** Cambia una dieta, también una anterior: es su historial. */
export async function updateDiet(ctx: HouseholdContext, input: In["diets"]["update"], _t: Translate): Promise<Out["diets"]["update"]> {
  requirePermission(ctx, "pets.supply.manage");
  return ctx.db.transaction(async (tx) => {
    // La mascota de una dieta no cambia nunca.
    const pet = await lockPet(tx, (await dietOf(tx, input.dietId)).petId);
    const row = await dietOf(tx, input.dietId);
    if (input.supplyId != null && input.supplyId !== row.supplyId) await assertSupply(tx, pet.id, input.supplyId);
    const wanted = {
      foodName: input.foodName ?? row.foodName,
      brand: sent(input.brand, row.brand),
      foodType: input.foodType ?? row.foodType,
      dailyAmountGrams: sent(input.dailyAmountGrams, row.dailyAmountGrams),
      mealsPerDay: sent(input.mealsPerDay, row.mealsPerDay),
      supplyId: sent(input.supplyId, row.supplyId),
      startDate: input.startDate ?? row.startDate,
      endDate: sent(input.endDate, row.endDate),
      notes: sent(input.notes, row.notes),
    };
    if (wanted.endDate !== null && wanted.endDate < wanted.startDate) throw invalid("endDate", "El fin no puede ser antes que el inicio");
    const mealTimes = [...(input.mealTimes ?? row.mealTimes)].sort();
    const changes = changedFields(row, wanted);
    if (Object.keys(changes).length === 0 && mealTimes.join() === row.mealTimes.join()) return detail({ ...ctx, db: tx }, row.id);
    if (changes.startDate !== undefined || changes.endDate !== undefined) await assertFree(tx, pet.id, wanted, row.id);
    await tx.updateTable("pets_diet").set({ ...changes, mealTimes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    return detail({ ...ctx, db: tx }, row.id);
  });
}

/** Borra una dieta. La anterior no se reabre sola. */
export async function removeDiet(ctx: HouseholdContext, input: In["diets"]["remove"], _t: Translate): Promise<Out["diets"]["remove"]> {
  requirePermission(ctx, "pets.supply.manage");
  await ctx.db.transaction(async (tx) => {
    await lockPet(tx, (await dietOf(tx, input.dietId)).petId);
    await dietOf(tx, input.dietId);
    await tx.deleteFrom("pets_diet").where("id", "=", input.dietId).execute();
  });
  return { id: input.dietId, deleted: true };
}
