import type { OtherCost } from "@fogarr/module-vehicles/domain/types";
import { COST_DESCRIPTION_MAX, type Cost, type PageQuery } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { setAttachments } from "./attachment-links";
import { canDeleteRecord, canUpdateRecord, readVehicle, refOf, requireDeleteRecord, sourceOf, writableVehicle, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost } from "./cost-link";
import { notFound } from "./errors";
import { attachmentIdsOf, changedFields, doneDay, unlinkAll, type RemoveOptions } from "./record-support";
import { refreshVehicle } from "./refresh";
import { readSettings } from "./read-settings";

// Otros costes (RF-VEH-29): aparcamiento, peajes, lavados… Sus kilómetros son solo un dato, no crean lectura.

const otherQuery = (db: TenantDb) => db.selectFrom("vehicles_other_cost").selectAll();
type OtherRow = Awaited<ReturnType<ReturnType<typeof otherQuery>["executeTakeFirstOrThrow"]>>;
type Fields = Pick<OtherRow, "kind" | "costDate" | "description" | "amountCents" | "odometerKm">;

async function toOtherCosts(ctx: HouseholdContext, vehicle: VehicleRow, rows: readonly OtherRow[]): Promise<OtherCost[]> {
  if (rows.length === 0) return [];
  const receipts = await attachmentIdsOf(ctx, rows.map((row) => refOf("otherCost", row.id)), "receipt");
  const archived = vehicle.archivedAt !== null;
  return rows.map((row) => ({
    id: row.id,
    vehicleId: row.vehicleId,
    kind: row.kind,
    costDate: row.costDate,
    description: row.description,
    amountCents: row.amountCents,
    odometerKm: row.odometerKm,
    receiptAttachmentIds: receipts(refOf("otherCost", row.id)),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: !archived && canUpdateRecord(ctx),
    canDelete: !archived && canDeleteRecord(ctx, row),
  }));
}

async function otherCostOf(db: TenantDb, vehicleId: string, id: string): Promise<OtherRow> {
  const row = await otherQuery(db).where("id", "=", id).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Coste");
  return row;
}

async function detail(ctx: HouseholdContext, vehicleId: string, id: string, t: Translate, written: Cost | null = null): Promise<Out["otherCosts"]["get"]> {
  const vehicle = await readVehicle(ctx, vehicleId);
  const [other] = await toOtherCosts(ctx, vehicle, [await otherCostOf(ctx.db, vehicle.id, id)]);
  return { ...(other as OtherCost), cost: await costForDetail(ctx, "otherCost", id, t, written), warnings: [] };
}

export async function listOtherCosts(ctx: HouseholdContext, input: In["otherCosts"]["list"] & PageQuery, _t: Translate): Promise<Out["otherCosts"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const rows = await keysetPage(otherQuery(ctx.db).where("vehicleId", "=", vehicle.id), {
    table: "vehicles_other_cost",
    orderBy: [
      { column: "costDate", direction: "desc" },
      { column: "createdAt", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toOtherCosts(ctx, vehicle, page.items), nextCursor: page.nextCursor };
}

export async function getOtherCost(ctx: HouseholdContext, input: In["otherCosts"]["get"], t: Translate): Promise<Out["otherCosts"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  return detail(ctx, input.vehicleId, input.otherCostId, t);
}

/** «Peaje AP-7 · León», recortando el concepto para que quepa en el coste. */
function costDescription(t: Translate, vehicle: VehicleRow, title: string): string {
  const room = COST_DESCRIPTION_MAX - t("vehicles.cost.otherCost", { title: "", vehicle: vehicle.name }).length;
  // Sin dejar medio emoji al cortar.
  return t("vehicles.cost.otherCost", { title: title.slice(0, room).replace(/[\uD800-\uDBFF]$/, ""), vehicle: vehicle.name });
}

async function syncOtherCost(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, id: string, fields: Fields, before: Fields | null, options: In["otherCosts"]["create"]["cost"], t: Translate): Promise<Cost | null> {
  return syncCost(
    ctx,
    tx,
    {
      entity: "otherCost",
      id,
      vehicleId: vehicle.id,
      before: before && { amountCents: before.amountCents, date: before.costDate, description: costDescription(t, vehicle, before.description) },
      amountCents: fields.amountCents,
      date: fields.costDate,
      description: costDescription(t, vehicle, fields.description),
      options,
      createExpenseByDefault: (await readSettings(tx)).createExpenseByDefault.otherCost,
    },
    t,
  );
}

const eventOf = (vehicle: VehicleRow, id: string, { kind, description }: Pick<Fields, "kind" | "description">) => ({
  payload: { vehicleId: vehicle.id, otherCostId: id, kind },
  options: { ref: refOf("otherCost", id), summaryParams: { title: description, vehicle: vehicle.name } },
});

export async function createOtherCost(ctx: HouseholdContext, input: In["otherCosts"]["create"], t: Translate): Promise<Out["otherCosts"]["create"]> {
  requirePermission(ctx, "vehicles.record.create");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const fields: Fields = { kind: input.kind ?? "OTHER", costDate: doneDay(ctx, input.costDate, "costDate"), description: input.description, amountCents: input.amountCents, odometerKm: input.odometerKm ?? null };
    const id = createId();
    await tx.insertInto("vehicles_other_cost").values({ id, vehicleId: vehicle.id, ...fields, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now }).execute();
    await setAttachments(ctx, tx, refOf("otherCost", id), { receipt: input.receiptAttachmentIds });
    const cost = await syncOtherCost(ctx, tx, vehicle, id, fields, null, input.cost, t);
    const { payload, options } = eventOf(vehicle, id, fields);
    await emit(ctx, "vehicles.otherCost.recorded", payload, { tx, ...options });
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    return detail({ ...ctx, db: tx }, vehicle.id, id, t, cost);
  });
}

export async function updateOtherCost(ctx: HouseholdContext, input: In["otherCosts"]["update"], t: Translate): Promise<Out["otherCosts"]["update"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await otherCostOf(tx, vehicle.id, input.otherCostId);
    const wanted: Fields = {
      kind: input.kind ?? row.kind,
      costDate: input.costDate === undefined ? row.costDate : doneDay(ctx, input.costDate, "costDate"),
      description: input.description ?? row.description,
      amountCents: input.amountCents ?? row.amountCents,
      odometerKm: input.odometerKm === undefined ? row.odometerKm : input.odometerKm,
    };
    const changes = changedFields(row, wanted);
    const filesChanged = await setAttachments(ctx, tx, refOf("otherCost", row.id), { receipt: input.receiptAttachmentIds });
    const changed = Object.keys(changes).length > 0 || filesChanged;
    if (changed) await tx.updateTable("vehicles_other_cost").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const cost = await syncOtherCost(ctx, tx, vehicle, row.id, wanted, row, input.cost, t);
    if (changed || cost) {
      const { payload, options } = eventOf(vehicle, row.id, wanted);
      await emit(ctx, "vehicles.otherCost.updated", payload, { tx, ...options });
    }
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    return detail({ ...ctx, db: tx }, vehicle.id, row.id, t, cost);
  });
}

export async function removeOtherCost(ctx: HouseholdContext, input: In["otherCosts"]["remove"] & RemoveOptions, _t: Translate): Promise<Out["otherCosts"]["remove"]> {
  requirePermission(ctx, "vehicles.record.delete");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await otherCostOf(tx, vehicle.id, input.otherCostId);
    requireDeleteRecord(ctx, row);
    await dropCost(ctx, tx, "otherCost", row.id, input.deleteExpense);
    await unlinkAll(ctx, tx, refOf("otherCost", row.id));
    await tx.deleteFrom("vehicles_other_cost").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, refOf("otherCost", row.id), { tx });
    const { payload, options } = eventOf(vehicle, row.id, row);
    await emit(ctx, "vehicles.otherCost.deleted", payload, { tx, ...options });
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
  });
  return { id: input.otherCostId, deleted: true };
}
