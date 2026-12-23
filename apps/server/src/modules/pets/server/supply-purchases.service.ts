import { daysCovered } from "@fogarr/module-pets/domain/supply-forecast";
import type { SupplyPurchase } from "@fogarr/module-pets/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import type { Cost, PageQuery } from "@fogarr/core/contract";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { countDocumentsOf } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { releaseAttachments, removeDocumentsOf, setAttachments } from "./attachment-links";
import { createOnce, isSamePayment } from "./client-id";
import { doneDay, isCurrent, refOf, sourceOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost, type CostOf } from "./cost-link";
import { alreadySaved, notFound, petNotActive } from "./errors";
import { attachmentIdsOf } from "./health-support";
import { supplyOf } from "./supplies.service";
import { declareRestock, lockSupply, recalculate, startCycle } from "./supply-reminders";

// Compras de un suministro (RF-MAS-92 y RF-MAS-111). Cada alta y cada borrado recalculan cuándo se acaba con el
// suministro bloqueado: dos a la vez cuentan las dos. El importe vive en `core_cost`.

const purchaseQuery = (db: TenantDb) => db.selectFrom("pets_supply_purchase").selectAll();
type PurchaseRow = Awaited<ReturnType<ReturnType<typeof purchaseQuery>["executeTakeFirstOrThrow"]>>;

const LATEST_FIRST = [
  { column: "purchasedOn", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

async function toPurchases(ctx: HouseholdContext, rows: readonly PurchaseRow[]): Promise<SupplyPurchase[]> {
  if (rows.length === 0) return [];
  const canDelete = ctx.can("pets.supply.recordPurchase");
  const [supplies, receipts, papers] = await Promise.all([
    ctx.db.selectFrom("pets_supply").select(["id", "name", "petId"]).where("id", "in", [...new Set(rows.map((row) => row.supplyId))]).execute(),
    // Un ticket dice lo que costó: sin permiso para ver costes, no se enseña.
    attachmentIdsOf(ctx, ctx.can("pets.cost.read") ? rows.map((row) => refOf("supplyPurchase", row.id)) : [], "receipt"),
    countDocumentsOf(ctx.db, refOf("supplyPurchase", ""), canDelete ? rows.map((row) => row.id) : []),
  ]);
  return rows.map((row) => {
    const supply = supplies.find((item) => item.id === row.supplyId);
    return {
      id: row.id,
      supplyId: row.supplyId,
      supplyName: supply?.name ?? "",
      petId: supply?.petId ?? null,
      purchasedOn: row.purchasedOn,
      packages: row.packages,
      notes: row.notes,
      receiptAttachmentIds: receipts(refOf("supplyPurchase", row.id)),
      createdByMemberId: row.createdByMemberId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      // Una compra mal apuntada se borra y se repite.
      canUpdate: false,
      canDelete,
      documentCount: papers.get(row.id) ?? 0,
    };
  });
}

async function purchaseOf(db: TenantDb, id: string): Promise<PurchaseRow> {
  const row = await purchaseQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Compra");
  return row;
}

async function detail(ctx: HouseholdContext, id: string, t: Translate, written: Cost | null = null): Promise<Out["supplyPurchases"]["get"]> {
  const [[purchase], cost] = await Promise.all([toPurchases(ctx, [await purchaseOf(ctx.db, id)]), costForDetail(ctx, "supplyPurchase", id, t, written)]);
  return { ...(purchase as SupplyPurchase), cost };
}

export async function listPurchases(ctx: HouseholdContext, input: In["supplyPurchases"]["list"] & PageQuery, _t: Translate): Promise<Out["supplyPurchases"]["list"]> {
  requirePermission(ctx, "pets.supply.read");
  let query = purchaseQuery(ctx.db);
  if (input.supplyId !== undefined) query = query.where("supplyId", "=", (await supplyOf(ctx.db, input.supplyId)).id);
  const page = toPage(await keysetPage(query, { table: "pets_supply_purchase", orderBy: LATEST_FIRST, query: input }).execute(), input, (row) => row);
  return { items: await toPurchases(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getPurchase(ctx: HouseholdContext, input: In["supplyPurchases"]["get"], t: Translate): Promise<Out["supplyPurchases"]["get"]> {
  requirePermission(ctx, "pets.supply.read");
  return detail(ctx, input.purchaseId, t);
}

/** Lo de una mascota se le apunta a ella; lo de todas, al suministro (RF-MAS-111). El gasto no dice qué se compró. */
const costOf = (pet: PetRow | null, supplyId: string, id: string, t: Translate): CostOf => ({
  type: "supplyPurchase",
  id,
  subject: pet === null ? refOf("supply", supplyId) : refOf("pet", pet.id),
  description: pet === null ? t("pets.cost.sharedSupplyPurchase") : t("pets.cost.supplyPurchase", { pet: pet.name }),
});

/**
 * Registra una compra: empieza otro ciclo, así que retira la propuesta pendiente y mueve el aviso (RF-MAS-93 d).
 * Una antigua que no cambia cuándo se acaba es historial: no empieza nada.
 */
export async function createPurchase(ctx: HouseholdContext, input: In["supplyPurchases"]["create"], t: Translate): Promise<Out["supplyPurchases"]["create"]> {
  requirePermission(ctx, "pets.supply.recordPurchase");
  if (input.cost !== undefined) requirePermission(ctx, "pets.cost.read");
  const purchasedOn = doneDay(ctx, input.purchasedOn, "purchasedOn");
  const packages = input.packages ?? 1;
  const find = async (db: TenantDb, id: string) => {
    const row = await purchaseQuery(db).where("id", "=", id).executeTakeFirst();
    if (!row) return null;
    const saved = await detail({ ...ctx, db }, id, t);
    const isSame =
      row.supplyId === input.supplyId &&
      row.packages === packages &&
      (input.purchasedOn === undefined || row.purchasedOn === purchasedOn) &&
      row.notes === (input.notes ?? null) &&
      isSamePayment(ctx, saved, input);
    if (!isSame) throw alreadySaved();
    return saved;
  };
  const create = async (tx: TenantDb) => {
    const locked = await lockSupply(tx, input.supplyId);
    if (!locked) throw notFound("Suministro");
    const { supply, pets } = locked;
    const pet = supply.petId === null ? null : (pets.get(supply.petId) as PetRow);
    if (pet !== null && !isCurrent(pet)) throw petNotActive();
    const { id } = await tx
      .insertInto("pets_supply_purchase")
      .values({ id: input.id ?? createId(), supplyId: supply.id, purchasedOn, packages, coverageDays: daysCovered(supply, packages), notes: input.notes ?? null, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
      .returning("id")
      .executeTakeFirstOrThrow();
    const ref = refOf("supplyPurchase", id);
    // Antes que el coste: su gasto nace ya con el ticket.
    await setAttachments(ctx, tx, ref, { receipt: input.receiptAttachmentIds });
    const { cost } = await syncCost(ctx, tx, { of: costOf(pet, supply.id, id, t), dateBefore: null, date: purchasedOn, input: input.cost }, t);
    const source = sourceOf(ctx, tx);
    const next = await recalculate(source, supply);
    const isNewCycle = purchasedOn >= (supply.lastPurchasedOn ?? "") || next.estimatedRunOutDate !== supply.estimatedRunOutDate;
    await declareRestock(source, isNewCycle ? await startCycle(source, next) : next, pet);
    // Sin el nombre del suministro: podría ser un medicamento.
    await emit(ctx, "pets.supplyPurchase.recorded", { supplyId: supply.id, purchaseId: id, ...(pet === null ? {} : { petId: pet.id }) }, {
      tx,
      ref,
      ...(pet === null ? { summaryKey: "pets.activity.sharedSupplyPurchase.recorded" } : { summaryParams: { pet: pet.name } }),
    });
    return detail({ ...ctx, db: tx }, id, t, cost);
  };
  return createOnce(ctx, { id: input.id, pkey: "pets_supply_purchase_pkey", find, create });
}

/** Borra una compra con su coste (RF-MAS-115): el suministro vuelve a acabarse cuando digan las demás. */
export async function removePurchase(ctx: HouseholdContext, input: In["supplyPurchases"]["remove"], _t: Translate): Promise<Out["supplyPurchases"]["remove"]> {
  requirePermission(ctx, "pets.supply.recordPurchase");
  await ctx.db.transaction(async (tx) => {
    // El suministro de una compra no cambia nunca.
    const locked = await lockSupply(tx, (await purchaseOf(tx, input.purchaseId)).supplyId);
    if (!locked) throw notFound("Compra");
    const { id } = await purchaseOf(tx, input.purchaseId);
    const { supply, pets } = locked;
    await dropCost(ctx, tx, "supplyPurchase", id, input.deleteExpense === undefined ? undefined : String(input.deleteExpense) === "true");
    await releaseAttachments(ctx, tx, [refOf("supplyPurchase", id)]);
    await tx.deleteFrom("pets_supply_purchase").where("id", "=", id).execute();
    const source = sourceOf(ctx, tx);
    const next = await recalculate(source, supply);
    await removeDocumentsOf(ctx, tx, [refOf("supplyPurchase", id)]);
    await declareRestock(source, next, supply.petId === null ? null : (pets.get(supply.petId) ?? null));
  });
  return { id: input.purchaseId, deleted: true };
}
