import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { createId } from "@fogarr/core/lib/ids";
import { getCostFor, recordCost, removeCost, updateCost } from "@/core/costs";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { releaseAttachments, setAttachments } from "./attachment-links";
import { billQuery, LATEST_BILLS_FIRST, toBills, type BillRow } from "./bill-records";
import { canReadCosts } from "./common";
import { billRef, contractRef } from "./contract-records";
import { invalid, notFound } from "./errors";

// Recibos de un contrato (RF-MAN-47). El coste es del núcleo, con el recibo como origen y el contrato
// como sujeto; `amountCents` es su copia de trabajo. Uno de baja también los admite: el último llega
// después.

type In = InferContractRouterInputs<typeof maintenanceContract>["bills"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["bills"];
type Detail = Out["get"];
type ListInput = Omit<In["list"], "limit"> & { limit?: number | undefined };

/** Categoría de Gastos que se propone. */
const COST_CATEGORY = "utilities";

type Checked = Pick<BillRow, "periodStart" | "periodEnd" | "consumptionMilli" | "consumptionUnit">;
function assertCoherent({ periodStart, periodEnd, consumptionMilli, consumptionUnit }: Checked): void {
  if (periodStart !== null && periodEnd !== null && periodEnd < periodStart) throw invalid("periodEnd", "El periodo no puede terminar antes de empezar");
  if ((consumptionMilli === null) !== (consumptionUnit === null)) throw invalid(consumptionMilli === null ? "consumptionMilli" : "consumptionUnit", "Indica el consumo con su unidad, o ninguno");
}

async function billDetail(ctx: HouseholdContext, billId: string, t: Translate, written: Detail["cost"] = null): Promise<Detail> {
  const [bill] = await toBills(ctx, await billQuery(ctx.db).where("id", "=", billId).execute());
  if (!bill) throw notFound("Recibo");
  const cost = canReadCosts(ctx) ? await getCostFor(ctx, billRef(billId), t) : null;
  // El coste recién escrito lleva el aviso de que su gasto no se pudo crear; releído, ya no.
  return { ...bill, cost: cost && written?.warning ? { ...cost, warning: written.warning } : cost };
}

export async function listBills(ctx: HouseholdContext, input: ListInput, _t: Translate): Promise<Out["list"]> {
  requirePermission(ctx, "maintenance.contract.read");
  const contract = await ctx.db.selectFrom("maintenance_contract").select("id").where("id", "=", input.contractId).executeTakeFirst();
  if (!contract) throw notFound("Contrato");
  const rows = await keysetPage(billQuery(ctx.db).where("contractId", "=", contract.id), { table: "maintenance_contract_bill", orderBy: LATEST_BILLS_FIRST, query: input }).execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toBills(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getBill(ctx: HouseholdContext, input: In["get"], t: Translate): Promise<Out["get"]> {
  requirePermission(ctx, "maintenance.contract.read");
  return billDetail(ctx, input.billId, t);
}

/** El contrato, sujeto: borrarlo espera a que esto confirme, o ya no está. */
async function holdContract(tx: TenantDb, contractId: string): Promise<{ id: string; name: string }> {
  const contract = await tx.selectFrom("maintenance_contract").select(["id", "name"]).where("id", "=", contractId).forKeyShare().executeTakeFirst();
  if (!contract) throw notFound("Contrato");
  return contract;
}

/** El recibo bloqueado, y antes su contrato. */
async function lockBill(tx: TenantDb, billId: string): Promise<BillRow> {
  const facts = await tx.selectFrom("maintenance_contract_bill").select("contractId").where("id", "=", billId).executeTakeFirst();
  if (!facts) throw notFound("Recibo");
  await tx.selectFrom("maintenance_contract").select("id").where("id", "=", facts.contractId).forKeyShare().execute();
  const row = await billQuery(tx).where("id", "=", billId).forUpdate().executeTakeFirst();
  if (!row) throw notFound("Recibo");
  return row;
}

/** Registra un recibo y su coste. No crea un gasto salvo que se pida (RF-MAN-47 c). */
export async function createBill(ctx: HouseholdContext, input: In["create"], t: Translate): Promise<Out["create"]> {
  requirePermission(ctx, "maintenance.contract.update");
  requirePermission(ctx, "maintenance.intervention.readCosts");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const contract = await holdContract(tx, input.contractId);
    const id = createId();
    const ref = billRef(id);
    const facts = { periodStart: input.periodStart ?? null, periodEnd: input.periodEnd ?? null, consumptionMilli: input.consumptionMilli ?? null, consumptionUnit: input.consumptionUnit ?? null };
    assertCoherent(facts);
    await tx
      .insertInto("maintenance_contract_bill")
      .values({ id, contractId: contract.id, ...facts, issuedOn: input.issuedOn, amountCents: input.amountCents, notes: input.notes ?? null, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
      .execute();
    // Antes que el coste: el núcleo pasa al gasto las facturas que ya estén enlazadas (apartado 8.2).
    await setAttachments(ctx, tx, ref, { invoice: input.invoiceAttachmentIds });
    const cost = await recordCost(
      inTx,
      {
        source: ref,
        subject: contractRef(contract.id),
        amountCents: input.amountCents,
        date: input.issuedOn,
        description: contract.name,
        paidByMemberId: input.paidByMemberId,
        categoryHint: COST_CATEGORY,
        createExpense: input.createExpense,
      },
      t,
    );
    await emit(ctx, "maintenance.contractBill.recorded", { billId: id, contractId: contract.id, issuedOn: input.issuedOn }, { tx, ref });
    return billDetail(inTx, id, t, cost);
  });
}

/**
 * Cambia lo enviado. Si el gasto enlazado no admite el cambio, `COST_LOCKED_*` y no se guarda nada.
 * Solo pasa al coste lo que cambia: reenviar el importe que se vio no deshace una corrección hecha en
 * Gastos que aún no ha llegado aquí.
 */
export async function updateBill(ctx: HouseholdContext, input: In["update"], t: Translate): Promise<Out["update"]> {
  requirePermission(ctx, "maintenance.contract.update");
  if (input.amountCents !== undefined || input.paidByMemberId !== undefined || input.createExpense !== undefined) requirePermission(ctx, "maintenance.intervention.readCosts");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const row = await lockBill(tx, input.billId);
    const ref = billRef(row.id);
    const wanted = {
      periodStart: input.periodStart === undefined ? row.periodStart : input.periodStart,
      periodEnd: input.periodEnd === undefined ? row.periodEnd : input.periodEnd,
      issuedOn: input.issuedOn ?? row.issuedOn,
      consumptionMilli: input.consumptionMilli === undefined ? row.consumptionMilli : input.consumptionMilli,
      consumptionUnit: input.consumptionUnit === undefined ? row.consumptionUnit : input.consumptionUnit,
      notes: input.notes === undefined ? row.notes : input.notes,
    };
    assertCoherent(wanted);
    const changedKeys = (Object.keys(wanted) as Array<keyof typeof wanted>).filter((key) => wanted[key] !== row[key]);
    let touched = await setAttachments(ctx, tx, ref, { invoice: input.invoiceAttachmentIds });

    const patch = {
      ...(input.amountCents === undefined || input.amountCents === row.amountCents ? {} : { amountCents: input.amountCents }),
      ...(wanted.issuedOn === row.issuedOn ? {} : { date: wanted.issuedOn }),
      ...(input.paidByMemberId === undefined ? {} : { paidByMemberId: input.paidByMemberId }),
      ...(input.createExpense === true ? { createExpense: true } : {}),
    };
    let written: Detail["cost"] = null;
    if (Object.keys(patch).length > 0) {
      written = await updateCost(inTx, ref, patch, t);
      touched = true;
    }
    if (touched || changedKeys.length > 0) {
      await tx.updateTable("maintenance_contract_bill").set({ ...wanted, amountCents: written?.amountCents ?? row.amountCents, updatedAt: ctx.now }).where("id", "=", row.id).execute();
      await emit(ctx, "maintenance.contractBill.updated", { billId: row.id, contractId: row.contractId }, { tx, ref });
    }
    return billDetail(inTx, row.id, t, written);
  });
}

/** Borra un recibo y su coste; su gasto, salvo que se pida conservarlo o ya no se pueda borrar. */
export async function removeBill(ctx: HouseholdContext, input: In["remove"], _t: Translate): Promise<Out["remove"]> {
  requirePermission(ctx, "maintenance.contract.update");
  await ctx.db.transaction(async (tx) => {
    const row = await lockBill(tx, input.billId);
    const ref = billRef(row.id);
    await removeCost({ ...ctx, db: tx }, ref, input.deleteExpense === undefined ? {} : { deleteExpense: input.deleteExpense });
    await releaseAttachments(ctx, tx, [ref]);
    await tx.deleteFrom("maintenance_contract_bill").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, ref, { tx });
    await emit(ctx, "maintenance.contractBill.deleted", { billId: row.id, contractId: row.contractId }, { tx, ref });
  });
  return { id: input.billId, deleted: true };
}
