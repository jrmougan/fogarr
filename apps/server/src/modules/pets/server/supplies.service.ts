import type { EntityRef } from "@fogarr/core/kernel";
import type { Supply } from "@fogarr/module-pets/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import { DEFAULT_PAGE_LIMIT, type PageQuery } from "@fogarr/core/contract";
import { assertContact } from "@/core/contacts";
import { countExpenseDocuments, lockCostSource } from "@/core/costs";
import { toPage, type TenantDb } from "@/core/db";
import { countDocumentsOf } from "@/core/documents";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { listProposals } from "@/core/list-proposals";
import { requirePermission } from "@/core/permissions";
import { todayIn } from "@fogarr/core/lib/dates";
import { cancelForFrom } from "@/core/reminders";
import { releaseAttachments, removeDocumentsOf } from "./attachment-links";
import { changedFields, contactRefs, isCurrent, lockCurrentPet, readPet, refOf, sourceOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { dropCost } from "./cost-link";
import { invalid, notFound, petNotActive } from "./errors";
import { sent } from "./health-support";
import { applyRuleToLastPurchase, declareRestock, lockSupply, pendingProposals, proposeNow, quietShared, recalculate, restockOnOf, startCycle, stopSupplies, supplyQuery, withdrawRestock, type SupplyRow } from "./supply-reminders";

// Suministros recurrentes (RF-MAS-91 y RF-MAS-93). Cuándo se acaban sale siempre de sus compras
// (`supply-reminders.ts`): aquí no se escribe a mano.

// ---------------------------------------------------------------------------------------
// Lecturas

/** ¿Ve las propuestas a Listas y puede confirmarlas? Las dos cosas las sabe el núcleo. */
async function listsAccess(ctx: HouseholdContext): Promise<{ sees: boolean; decides: boolean }> {
  const { items, canDecide } = await listProposals(ctx, { limit: 1 });
  return { sees: canDecide || items.length > 0, decides: canDecide };
}

/** Lo que se va con cada suministro: los documentos de sus compras y, si se borran, los de los gastos de esas compras. */
async function documentsLostWith(ctx: HouseholdContext, supplyIds: readonly string[]): Promise<(id: string) => { documentCount: number; expenseDocumentCount: number }> {
  const none = { documentCount: 0, expenseDocumentCount: 0 };
  if (!ctx.can("pets.supply.manage")) return () => none;
  const purchases = await ctx.db.selectFrom("pets_supply_purchase").select(["id", "supplyId"]).where("supplyId", "in", [...supplyIds]).execute();
  const inExpenses = (rows: typeof purchases) => countExpenseDocuments(ctx.db, "pets", { entityType: "supplyPurchase", sourceIds: rows.map((row) => row.id) });
  const papers = await countDocumentsOf(ctx.db, refOf("supplyPurchase", ""), purchases.map((row) => row.id));
  // Casi nunca hay ninguno: se mira de una vez y solo entonces de cuál es.
  const any = (await inExpenses(purchases)) > 0;
  const byId = new Map<string, { documentCount: number; expenseDocumentCount: number }>();
  for (const id of supplyIds) {
    const own = purchases.filter((row) => row.supplyId === id);
    byId.set(id, { documentCount: own.reduce((sum, row) => sum + (papers.get(row.id) ?? 0), 0), expenseDocumentCount: any ? await inExpenses(own) : 0 });
  }
  return (id) => byId.get(id) ?? none;
}

async function toSupplies(ctx: HouseholdContext, rows: readonly SupplyRow[]): Promise<Supply[]> {
  if (rows.length === 0) return [];
  const petIds = [...new Set(rows.flatMap((row) => row.petId ?? []))];
  const [pets, contact, proposals, lists, lost] = await Promise.all([
    petIds.length === 0 ? [] : ctx.db.selectFrom("pets_pet").select(["id", "name"]).where("id", "in", petIds).execute(),
    contactRefs(ctx, rows.map((row) => row.shopContactId)),
    pendingProposals(ctx.db, rows.map((row) => row.id)),
    listsAccess(ctx),
    documentsLostWith(ctx, rows.map((row) => row.id)),
  ]);
  return rows.map((row) => ({
    id: row.id,
    petId: row.petId,
    petName: pets.find((pet) => pet.id === row.petId)?.name ?? null,
    name: row.name,
    brand: row.brand,
    category: row.category,
    packageQuantity: row.packageQuantity,
    packageUnit: row.packageUnit,
    dailyConsumption: row.dailyConsumption,
    restockMode: row.restockMode,
    restockIntervalDays: row.restockIntervalDays,
    leadDays: row.leadDays,
    lastPurchasedOn: row.lastPurchasedOn,
    estimatedRunOutDate: row.estimatedRunOutDate,
    restockOn: restockOnOf(row),
    usualPriceCents: ctx.can("pets.cost.read") ? row.usualPriceCents : null,
    shopContactId: row.shopContactId,
    shopContact: contact(row.shopContactId),
    isActive: row.isActive,
    pendingProposalId: lists.sees ? (proposals.get(row.id) ?? null) : null,
    canRequestRestock: row.isActive && lists.decides && ctx.can("pets.supply.recordPurchase"),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: ctx.can("pets.supply.manage"),
    canDelete: ctx.can("pets.supply.manage"),
    ...lost(row.id),
  }));
}

export async function supplyOf(db: TenantDb, id: string): Promise<SupplyRow> {
  const row = await supplyQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Suministro");
  return row;
}

const detail = async (ctx: HouseholdContext, id: string): Promise<Supply> => (await toSupplies(ctx, [await supplyOf(ctx.db, id)]))[0] as Supply;

/** El que antes se acaba, primero; los que no se sabe, al final. */
export async function listSupplies(ctx: HouseholdContext, input: In["supplies"]["list"] & PageQuery, _t: Translate): Promise<Out["supplies"]["list"]> {
  requirePermission(ctx, "pets.supply.read");
  const { petId, cursor } = input;
  let query = supplyQuery(ctx.db);
  if (petId !== undefined) {
    await readPet(ctx, petId);
    query = query.where((eb) => eb.or([eb("petId", "=", petId), eb("petId", "is", null)]));
  }
  if (String(input.includeInactive) !== "true") query = query.where("isActive", "=", true);
  if (cursor !== undefined) {
    // `keysetPage` no admite columnas que pueden ser nulas.
    const last = await supplyQuery(ctx.db).where("id", "=", cursor).executeTakeFirst();
    if (!last) return { items: [], nextCursor: null };
    const { estimatedRunOutDate: date } = last;
    query = query.where((eb) =>
      date === null
        ? eb.and([eb("estimatedRunOutDate", "is", null), eb("id", ">", last.id)])
        : eb.or([eb("estimatedRunOutDate", ">", date), eb.and([eb("estimatedRunOutDate", "=", date), eb("id", ">", last.id)]), eb("estimatedRunOutDate", "is", null)]),
    );
  }
  const rows = await query
    .orderBy("estimatedRunOutDate", (order) => order.asc().nullsLast())
    .orderBy("id")
    .limit((input.limit ?? DEFAULT_PAGE_LIMIT) + 1)
    .execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toSupplies(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getSupply(ctx: HouseholdContext, input: In["supplies"]["get"], _t: Translate): Promise<Out["supplies"]["get"]> {
  requirePermission(ctx, "pets.supply.read");
  return detail(ctx, input.supplyId);
}

// ---------------------------------------------------------------------------------------
// Escrituras

/** El precio habitual lo ve y lo escribe quien tiene `pets.cost.read`. */
const requirePriceAccess = (ctx: HouseholdContext, input: { usualPriceCents?: number | null | undefined }) => {
  if (input.usualPriceCents !== undefined) requirePermission(ctx, "pets.cost.read");
};

/** Lo que necesita cada modo para saber cuándo se acaba (RF-MAS-91 b). */
function assertRule(rule: Pick<SupplyRow, "restockMode" | "packageQuantity" | "dailyConsumption" | "restockIntervalDays">): void {
  if (rule.restockMode === "ESTIMATED") {
    if (rule.packageQuantity === null) throw invalid("packageQuantity", "Indica cuánto trae el envase");
    if (rule.dailyConsumption === null) throw invalid("dailyConsumption", "Indica cuánto se gasta al día");
  }
  if (rule.restockMode === "FIXED_INTERVAL" && rule.restockIntervalDays === null) throw invalid("restockIntervalDays", "Indica cada cuántos días se compra");
}

export async function createSupply(ctx: HouseholdContext, input: In["supplies"]["create"], _t: Translate): Promise<Out["supplies"]["create"]> {
  requirePermission(ctx, "pets.supply.manage");
  requirePriceAccess(ctx, input);
  const rule = { restockMode: input.restockMode, packageQuantity: input.packageQuantity ?? null, dailyConsumption: input.dailyConsumption ?? null, restockIntervalDays: input.restockIntervalDays ?? null };
  assertRule(rule);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pet = input.petId == null ? null : await lockCurrentPet(tx, input.petId);
    if (input.shopContactId != null) await assertContact(inside, input.shopContactId);
    const row = await tx
      .insertInto("pets_supply")
      .values({
        id: createId(),
        petId: pet?.id ?? null,
        name: input.name,
        brand: input.brand ?? null,
        category: input.category,
        packageUnit: input.packageUnit,
        ...rule,
        ...(input.leadDays === undefined ? {} : { leadDays: input.leadDays }),
        usualPriceCents: input.usualPriceCents ?? null,
        shopContactId: input.shopContactId ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    // Sin compras todavía no hay fecha: el aviso nace con la primera.
    return detail(inside, row.id);
  });
}

const RULE = ["restockMode", "packageQuantity", "dailyConsumption", "restockIntervalDays"] as const;

/**
 * Cambia lo enviado. Con compras no pasa a otra mascota: lo gastado está apuntado a la de antes, y al borrar una de
 * las dos se irían o se quedarían costes que son de la otra.
 */
export async function updateSupply(ctx: HouseholdContext, input: In["supplies"]["update"], _t: Translate): Promise<Out["supplies"]["update"]> {
  requirePermission(ctx, "pets.supply.manage");
  requirePriceAccess(ctx, input);
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const locked = await lockSupply(tx, input.supplyId, input.petId);
    if (!locked) throw notFound("Suministro");
    const { supply: row, pets } = locked;
    const petId = sent(input.petId, row.petId);
    const pet: PetRow | null | undefined = petId === null ? null : pets.get(petId);
    if (pet === undefined) throw notFound("Mascota");
    const isActive = input.isActive ?? row.isActive;
    if (petId !== row.petId && row.lastPurchasedOn !== null) throw invalid("petId", "Ya tiene compras apuntadas: crea otro suministro para la otra mascota");
    if (pet !== null && !isCurrent(pet) && (isActive || petId !== row.petId)) throw petNotActive();
    if (input.shopContactId != null && input.shopContactId !== row.shopContactId) await assertContact(inside, input.shopContactId);
    const wanted = {
      petId,
      name: input.name ?? row.name,
      brand: sent(input.brand, row.brand),
      category: input.category ?? row.category,
      packageQuantity: sent(input.packageQuantity, row.packageQuantity),
      packageUnit: input.packageUnit ?? row.packageUnit,
      dailyConsumption: sent(input.dailyConsumption, row.dailyConsumption),
      restockMode: input.restockMode ?? row.restockMode,
      restockIntervalDays: sent(input.restockIntervalDays, row.restockIntervalDays),
      leadDays: input.leadDays ?? row.leadDays,
      usualPriceCents: sent(input.usualPriceCents, row.usualPriceCents),
      shopContactId: sent(input.shopContactId, row.shopContactId),
      isActive,
    };
    assertRule(wanted);
    const changes = changedFields(row, wanted);
    if (Object.keys(changes).length === 0) return detail(inside, row.id);
    const saved = await tx.updateTable("pets_supply").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).returningAll().executeTakeFirstOrThrow();
    // Una dieta solo enlaza un suministro de su mascota o de todas.
    if (petId !== null && petId !== row.petId) await tx.updateTable("pets_diet").set({ supplyId: null, updatedAt: ctx.now }).where("supplyId", "=", row.id).where("petId", "<>", petId).execute();
    const source = sourceOf(ctx, tx);
    if (RULE.some((field) => field in changes)) await applyRuleToLastPurchase(source, saved);
    const next = await recalculate(source, saved);
    if (row.isActive && !next.isActive) await stopSupplies(source, [next]);
    else {
      // La propuesta que espera respuesta sigue al suministro: con otro nombre, o si ya no toca, se retira y el repaso la hará cuando toque.
      const restockOn = restockOnOf(next);
      const isStale = next.name !== row.name || (restockOn !== restockOnOf(row) && (restockOn === null || restockOn > todayIn(ctx.household.timezone, ctx.now)));
      const isPending = isStale && (await pendingProposals(tx, [row.id])).has(row.id);
      await declareRestock(source, isPending ? await startCycle(source, next) : next, pet);
    }
    return detail(inside, row.id);
  });
}

/** Borra los costes y los tickets de las compras de unos suministros. Devuelve las compras: sus documentos se borran después. */
async function dropPurchases(ctx: HouseholdContext, tx: TenantDb, supplyIds: readonly string[], deleteExpense: boolean | undefined): Promise<EntityRef[]> {
  const purchases = await tx.selectFrom("pets_supply_purchase").select("id").where("supplyId", "in", [...supplyIds]).orderBy("id").forUpdate().execute();
  // Todos los orígenes antes que ningún gasto: quien esté editando uno en Gastos toma primero el suyo.
  for (const { id } of purchases) await lockCostSource(tx, refOf("supplyPurchase", id));
  for (const { id } of purchases) await dropCost(ctx, tx, "supplyPurchase", id, deleteExpense);
  for (let start = 0; start < purchases.length; start += 500) {
    await releaseAttachments(ctx, tx, purchases.slice(start, start + 500).map(({ id }) => refOf("supplyPurchase", id)));
  }
  return purchases.map(({ id }) => refOf("supplyPurchase", id));
}

/** Los suministros ya están bloqueados. Las claves ajenas se llevan sus compras y sueltan las dietas. */
async function dropSupplies(ctx: HouseholdContext, tx: TenantDb, ids: readonly string[], deleteExpense: boolean | undefined): Promise<void> {
  if (ids.length === 0) return;
  const source = sourceOf(ctx, tx);
  const purchases = await dropPurchases(ctx, tx, ids, deleteExpense);
  for (const id of ids) await withdrawRestock(source, id);
  await tx.deleteFrom("pets_supply").where("id", "in", [...ids]).execute();
  // Desde aquí, lo que toma el turno de los recordatorios.
  await removeDocumentsOf(ctx, tx, purchases);
  for (const id of ids) await cancelForFrom(source, refOf("supply", id));
}

export async function removeSupply(ctx: HouseholdContext, input: In["supplies"]["remove"], _t: Translate): Promise<Out["supplies"]["remove"]> {
  requirePermission(ctx, "pets.supply.manage");
  await ctx.db.transaction(async (tx) => {
    if (!(await lockSupply(tx, input.supplyId))) throw notFound("Suministro");
    await dropSupplies(ctx, tx, [input.supplyId], input.deleteExpense === undefined ? undefined : String(input.deleteExpense) === "true");
  });
  return { id: input.supplyId, deleted: true };
}

/**
 * Borra TODOS los suministros de una mascota, con sus compras, costes, avisos y propuestas (RF-MAS-09). La
 * mascota ya está bloqueada. Se llama ANTES de tocar ningún recordatorio o documento: retirar una propuesta
 * bloquea el hogar, que va antes que el turno de los recordatorios.
 */
export async function removeSuppliesOf(ctx: HouseholdContext, tx: TenantDb, petId: string, deleteExpenses: boolean): Promise<void> {
  const supplies = await tx.selectFrom("pets_supply").select("id").where("petId", "=", petId).orderBy("id").forUpdate().execute();
  const source = sourceOf(ctx, tx);
  const quiet = await quietShared(source, petId);
  await dropSupplies(ctx, tx, supplies.map((row) => row.id), deleteExpenses);
  for (const id of quiet) await cancelForFrom(source, refOf("supply", id));
}

/** «Añadir a la lista»: crea la propuesta o devuelve la pendiente (RF-MAS-93 b). Vale también para uno sin aviso. */
export async function requestRestock(ctx: HouseholdContext, input: In["supplies"]["requestRestock"], _t: Translate): Promise<Out["supplies"]["requestRestock"]> {
  requirePermission(ctx, "pets.supply.recordPurchase");
  return ctx.db.transaction(async (tx) => {
    const locked = await lockSupply(tx, input.supplyId);
    if (!locked) throw notFound("Suministro");
    if (!locked.supply.isActive) throw invalid("supplyId", "El suministro está desactivado");
    // Con el suministro bloqueado nadie más propone: así se sabe si la propuesta es de esta petición.
    const before = (await pendingProposals(tx, [locked.supply.id])).get(locked.supply.id);
    const result = await proposeNow(ctx, tx, locked.supply);
    return result.available ? { available: true, proposalId: result.proposalId, created: result.proposalId !== before } : { available: false, proposalId: null, created: false };
  });
}
