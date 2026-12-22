import { fineAmountOn } from "@fogarr/module-vehicles/domain/fines";
import type { Fine } from "@fogarr/module-vehicles/domain/types";
import type { Cost, PageQuery } from "@fogarr/core/contract";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { setAttachments } from "./attachment-links";
import { canDeleteRecord, canUpdateRecord, readVehicle, refOf, requireDeleteRecord, sourceOf, writableVehicle, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost } from "./cost-link";
import { invalid, notFound } from "./errors";
import { attachmentIdsOf, changedFields, doneDay, revive, unlinkAll, type RemoveOptions } from "./record-support";
import { fineKey, refreshVehicle, REMINDER } from "./refresh";
import { readSettings } from "./read-settings";

// Multas (RF-VEH-27 y RF-VEH-28). Solo la pagada tiene coste. Ni el expediente ni la descripción salen
// de aquí: ni en la actividad, ni en los avisos, ni en la descripción del coste (RNF-VEH-11).

const fineQuery = (db: TenantDb) => db.selectFrom("vehicles_fine").selectAll();
type FineRow = Awaited<ReturnType<ReturnType<typeof fineQuery>["executeTakeFirstOrThrow"]>>;
type Fields = Pick<
  FineRow,
  "offenseDate" | "notifiedOn" | "authority" | "referenceNumber" | "description" | "location" | "fullAmountCents" | "reducedAmountCents" | "reducedUntilDate" | "pointsDeducted" | "driverMemberId" | "status" | "paidOn" | "amountCents" | "notes"
>;

async function toFines(ctx: HouseholdContext, vehicle: VehicleRow, rows: readonly FineRow[]): Promise<Fine[]> {
  if (rows.length === 0) return [];
  const documents = await attachmentIdsOf(ctx, rows.map((row) => refOf("fine", row.id)), "document");
  const archived = vehicle.archivedAt !== null;
  return rows.map((row) => ({
    id: row.id,
    vehicleId: row.vehicleId,
    offenseDate: row.offenseDate,
    notifiedOn: row.notifiedOn,
    authority: row.authority,
    referenceNumber: row.referenceNumber,
    description: row.description,
    location: row.location,
    fullAmountCents: row.fullAmountCents,
    reducedAmountCents: row.reducedAmountCents,
    reducedUntilDate: row.reducedUntilDate,
    pointsDeducted: row.pointsDeducted,
    driverMemberId: row.driverMemberId,
    status: row.status,
    paidOn: row.paidOn,
    amountCents: row.amountCents,
    notes: row.notes,
    documentAttachmentIds: documents(refOf("fine", row.id)),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: !archived && canUpdateRecord(ctx),
    canDelete: !archived && canDeleteRecord(ctx, row),
  }));
}

async function fineOf(db: TenantDb, vehicleId: string, id: string): Promise<FineRow> {
  const row = await fineQuery(db).where("id", "=", id).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Multa");
  return row;
}

async function detail(ctx: HouseholdContext, vehicleId: string, id: string, t: Translate, written: Cost | null = null): Promise<Out["fines"]["get"]> {
  const vehicle = await readVehicle(ctx, vehicleId);
  const [fine] = await toFines(ctx, vehicle, [await fineOf(ctx.db, vehicle.id, id)]);
  return { ...(fine as Fine), cost: await costForDetail(ctx, "fine", id, t, written), warnings: [] };
}

export async function listFines(ctx: HouseholdContext, input: In["fines"]["list"] & PageQuery, _t: Translate): Promise<Out["fines"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const rows = await keysetPage(fineQuery(ctx.db).where("vehicleId", "=", vehicle.id), {
    table: "vehicles_fine",
    orderBy: [
      { column: "offenseDate", direction: "desc" },
      { column: "createdAt", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toFines(ctx, vehicle, page.items), nextCursor: page.nextCursor };
}

export async function getFine(ctx: HouseholdContext, input: In["fines"]["get"], t: Translate): Promise<Out["fines"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  return detail(ctx, input.vehicleId, input.fineId, t);
}

// ---------------------------------------------------------------------------------------
// Escritura

/** Comprueba lo que cambia respecto a `before`: lo que ya estaba guardado no se vuelve a exigir. */
async function checkFields(tx: TenantDb, fields: Fields, before: Fields | null): Promise<void> {
  const touched = (...keys: Array<keyof Fields>) => before === null || keys.some((key) => fields[key] !== before[key]);
  const { offenseDate, notifiedOn, reducedUntilDate, reducedAmountCents, fullAmountCents, paidOn, driverMemberId } = fields;
  if (notifiedOn !== null && notifiedOn < offenseDate && touched("notifiedOn", "offenseDate")) throw invalid("notifiedOn", "La notificación es anterior a la infracción");
  if (reducedUntilDate !== null && reducedUntilDate < (notifiedOn ?? offenseDate) && touched("reducedUntilDate", "notifiedOn", "offenseDate")) throw invalid("reducedUntilDate", "El pronto pago termina antes de la multa");
  if (reducedAmountCents !== null && reducedAmountCents > fullAmountCents && touched("reducedAmountCents", "fullAmountCents")) throw invalid("reducedAmountCents", "El importe reducido es mayor que el de la multa");
  if (paidOn !== null && paidOn < offenseDate && touched("paidOn", "offenseDate")) throw invalid("paidOn", "El pago es anterior a la infracción");
  if (driverMemberId !== null && touched("driverMemberId")) {
    const member = await tx.selectFrom("core_member").select("id").where("id", "=", driverMemberId).where("status", "=", "ACTIVE").executeTakeFirst();
    if (!member) throw invalid("driverMemberId", "No es un miembro activo del hogar");
  }
}

type FineInput = Omit<In["fines"]["update"], "status" | "paidOn" | "amountCents" | "cost">;
/** Lo enviado sobre lo que había; el estado y el pago van aparte. */
const merge = (ctx: HouseholdContext, input: Partial<FineInput>, base: Fields): Fields => ({
  offenseDate: input.offenseDate === undefined ? base.offenseDate : doneDay(ctx, input.offenseDate, "offenseDate"),
  notifiedOn: input.notifiedOn === undefined ? base.notifiedOn : input.notifiedOn === null ? null : doneDay(ctx, input.notifiedOn, "notifiedOn"),
  authority: input.authority === undefined ? base.authority : input.authority,
  referenceNumber: input.referenceNumber === undefined ? base.referenceNumber : input.referenceNumber,
  description: input.description ?? base.description,
  location: input.location === undefined ? base.location : input.location,
  fullAmountCents: input.fullAmountCents ?? base.fullAmountCents,
  reducedAmountCents: input.reducedAmountCents === undefined ? base.reducedAmountCents : input.reducedAmountCents,
  reducedUntilDate: input.reducedUntilDate === undefined ? base.reducedUntilDate : input.reducedUntilDate,
  pointsDeducted: input.pointsDeducted ?? base.pointsDeducted,
  driverMemberId: input.driverMemberId === undefined ? base.driverMemberId : input.driverMemberId,
  status: base.status,
  paidOn: base.paidOn,
  amountCents: base.amountCents,
  notes: input.notes === undefined ? base.notes : input.notes,
});

type Payment = { amountCents: number | null; paidOn: PlainDate | null };
async function syncFineCost(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, id: string, fine: Payment, before: Payment, options: In["fines"]["pay"]["cost"], t: Translate): Promise<Cost | null> {
  const description = t("vehicles.cost.fine", { vehicle: vehicle.name });
  return syncCost(
    ctx,
    tx,
    {
      entity: "fine",
      id,
      vehicleId: vehicle.id,
      before: before.paidOn === null ? null : { amountCents: before.amountCents, date: before.paidOn, description },
      amountCents: fine.amountCents,
      date: fine.paidOn ?? "",
      description,
      options,
      createExpenseByDefault: (await readSettings(tx)).createExpenseByDefault.fine,
    },
    t,
  );
}

const eventOptions = (vehicle: VehicleRow, id: string) => ({ ref: refOf("fine", id), summaryParams: { vehicle: vehicle.name } });

export async function createFine(ctx: HouseholdContext, input: In["fines"]["create"], t: Translate): Promise<Out["fines"]["create"]> {
  requirePermission(ctx, "vehicles.record.create");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const { description, fullAmountCents } = input;
    const blank: Fields = {
      offenseDate: doneDay(ctx, input.offenseDate, "offenseDate"),
      description,
      fullAmountCents,
      notifiedOn: null,
      authority: null,
      referenceNumber: null,
      location: null,
      reducedAmountCents: null,
      reducedUntilDate: null,
      pointsDeducted: 0,
      driverMemberId: null,
      status: "PENDING",
      paidOn: null,
      amountCents: null,
      notes: null,
    };
    const fields = merge(ctx, input, blank);
    await checkFields(tx, fields, null);
    const id = createId();
    await tx.insertInto("vehicles_fine").values({ id, vehicleId: vehicle.id, ...fields, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now }).execute();
    await setAttachments(ctx, tx, refOf("fine", id), { document: input.documentAttachmentIds });
    await emit(ctx, "vehicles.fine.recorded", { vehicleId: vehicle.id, fineId: id }, { tx, ...eventOptions(vehicle, id) });
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    return detail({ ...ctx, db: tx }, vehicle.id, id, t);
  });
}

/** La marca como pagada, registra su coste y cierra su aviso. Repetido, no cambia nada. */
export async function payFine(ctx: HouseholdContext, input: In["fines"]["pay"], t: Translate): Promise<Out["fines"]["pay"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await fineOf(tx, vehicle.id, input.fineId);
    if (row.status === "PAID") return detail(inTx, vehicle.id, row.id, t);
    const paidOn = doneDay(ctx, input.paidOn, "paidOn");
    const payment = { status: "PAID" as const, paidOn, amountCents: input.amountCents ?? fineAmountOn(row, paidOn) };
    await checkFields(tx, { ...row, ...payment }, row);
    await tx.updateTable("vehicles_fine").set({ ...payment, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const cost = await syncFineCost(ctx, tx, vehicle, row.id, payment, row, input.cost, t);
    await emit(ctx, "vehicles.fine.statusChanged", { vehicleId: vehicle.id, fineId: row.id, from: row.status, to: "PAID" }, { tx, ...eventOptions(vehicle, row.id) });
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    return detail(inTx, vehicle.id, row.id, t, cost);
  });
}

export async function updateFine(ctx: HouseholdContext, input: In["fines"]["update"], t: Translate): Promise<Out["fines"]["update"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await fineOf(tx, vehicle.id, input.fineId);
    const status = input.status ?? row.status;
    for (const field of ["paidOn", "amountCents"] as const) {
      if (input[field] !== undefined && status !== "PAID") throw invalid(field, "La multa no está pagada: márcala como pagada");
    }
    const payment: Payment = status === "PAID" ? { paidOn: input.paidOn === undefined ? row.paidOn : doneDay(ctx, input.paidOn, "paidOn"), amountCents: input.amountCents ?? row.amountCents } : { paidOn: null, amountCents: null };
    const wanted: Fields = { ...merge(ctx, input, row), status, ...payment };
    await checkFields(tx, wanted, row);
    const ref = refOf("fine", row.id);
    const source = sourceOf(ctx, tx);
    const changes = changedFields(row, wanted);
    const filesChanged = await setAttachments(ctx, tx, ref, { document: input.documentAttachmentIds });
    const changed = Object.keys(changes).length > 0 || filesChanged;
    if (changed) await tx.updateTable("vehicles_fine").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const cost = await syncFineCost(ctx, tx, vehicle, row.id, payment, row, input.cost, t);
    if (status !== row.status) await emit(ctx, "vehicles.fine.statusChanged", { vehicleId: vehicle.id, fineId: row.id, from: row.status, to: status }, { tx, ...eventOptions(vehicle, row.id) });
    else if (changed || cost) await emit(ctx, "vehicles.fine.updated", { vehicleId: vehicle.id, fineId: row.id }, { tx, ...eventOptions(vehicle, row.id) });
    if (status === "PENDING" && row.status !== "PENDING" && wanted.reducedUntilDate !== null) {
      await revive(source, { ref, kind: REMINDER.fine, dedupeKey: fineKey(row.id), titleKey: "vehicles.reminder.fine", titleParams: { vehicle: vehicle.name }, dueDate: wanted.reducedUntilDate });
    }
    await refreshVehicle(source, vehicle.id);
    return detail({ ...ctx, db: tx }, vehicle.id, row.id, t, cost);
  });
}

export async function removeFine(ctx: HouseholdContext, input: In["fines"]["remove"] & RemoveOptions, _t: Translate): Promise<Out["fines"]["remove"]> {
  requirePermission(ctx, "vehicles.record.delete");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await fineOf(tx, vehicle.id, input.fineId);
    requireDeleteRecord(ctx, row);
    const ref = refOf("fine", row.id);
    const source = sourceOf(ctx, tx);
    await dropCost(ctx, tx, "fine", row.id, input.deleteExpense);
    await unlinkAll(ctx, tx, ref);
    await tx.deleteFrom("vehicles_fine").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, ref, { tx });
    await emit(ctx, "vehicles.fine.deleted", { vehicleId: vehicle.id, fineId: row.id }, { tx, ...eventOptions(vehicle, row.id) });
    await cancelForFrom(source, ref);
    await refreshVehicle(source, vehicle.id);
  });
  return { id: input.fineId, deleted: true };
}
