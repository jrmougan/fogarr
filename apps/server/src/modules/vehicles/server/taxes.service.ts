import { countryProfile } from "@fogarr/module-vehicles/domain/country-profiles/index";
import type { TaxPayment } from "@fogarr/module-vehicles/domain/types";
import type { Cost, PageQuery } from "@fogarr/core/contract";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { setAttachments } from "./attachment-links";
import { canDeleteRecord, canUpdateRecord, readVehicle, refOf, requireDeleteRecord, sourceOf, todayOf, writableVehicle, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost } from "./cost-link";
import { invalid, notFound, sectionDisabled, taxYearExists } from "./errors";
import { attachmentIdsOf, changedFields, doneDay, revive, unlinkAll, type RemoveOptions } from "./record-support";
import { refreshVehicle, REMINDER, taxKey } from "./refresh";
import { readSettings } from "./read-settings";

// Impuesto de circulación (RF-VEH-25), uno por año. Pendiente mientras no tenga fecha de pago: su
// importe es entonces una previsión y no hay coste.

const taxQuery = (db: TenantDb) => db.selectFrom("vehicles_tax_payment").selectAll();
type TaxRow = Awaited<ReturnType<ReturnType<typeof taxQuery>["executeTakeFirstOrThrow"]>>;
type Fields = Pick<TaxRow, "year" | "amountCents" | "isAmountEstimated" | "dueDate" | "paidOn" | "municipality" | "notes">;

const LAST_YEAR = 2199;

async function toTaxes(ctx: HouseholdContext, vehicle: VehicleRow, rows: readonly TaxRow[]): Promise<TaxPayment[]> {
  if (rows.length === 0) return [];
  const receipts = await attachmentIdsOf(ctx, rows.map((row) => refOf("taxPayment", row.id)), "receipt");
  const archived = vehicle.archivedAt !== null;
  return rows.map((row) => ({
    id: row.id,
    vehicleId: row.vehicleId,
    year: row.year,
    amountCents: row.amountCents,
    isAmountEstimated: row.isAmountEstimated,
    dueDate: row.dueDate,
    paidOn: row.paidOn,
    municipality: row.municipality,
    notes: row.notes,
    receiptAttachmentIds: receipts(refOf("taxPayment", row.id)),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: !archived && canUpdateRecord(ctx),
    canDelete: !archived && canDeleteRecord(ctx, row),
  }));
}

async function taxOf(db: TenantDb, vehicleId: string, id: string): Promise<TaxRow> {
  const row = await taxQuery(db).where("id", "=", id).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Impuesto");
  return row;
}

async function detail(ctx: HouseholdContext, vehicleId: string, id: string, t: Translate, written: Cost | null = null): Promise<Out["taxPayments"]["get"]> {
  const vehicle = await readVehicle(ctx, vehicleId);
  const [tax] = await toTaxes(ctx, vehicle, [await taxOf(ctx.db, vehicle.id, id)]);
  return { ...(tax as TaxPayment), cost: await costForDetail(ctx, "taxPayment", id, t, written), warnings: [] };
}

export async function listTaxes(ctx: HouseholdContext, input: In["taxPayments"]["list"] & PageQuery, _t: Translate): Promise<Out["taxPayments"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const rows = await keysetPage(taxQuery(ctx.db).where("vehicleId", "=", vehicle.id), {
    table: "vehicles_tax_payment",
    orderBy: [
      { column: "year", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toTaxes(ctx, vehicle, page.items), nextCursor: page.nextCursor };
}

export async function getTax(ctx: HouseholdContext, input: In["taxPayments"]["get"], t: Translate): Promise<Out["taxPayments"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  return detail(ctx, input.vehicleId, input.taxPaymentId, t);
}

/** El id del impuesto de un año, o `null` si no está apuntado. */
export async function findTaxOfYear(ctx: HouseholdContext, vehicleId: string, year: number): Promise<string | null> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const row = await ctx.db.selectFrom("vehicles_tax_payment").select("id").where("vehicleId", "=", vehicleId).where("year", "=", year).executeTakeFirst();
  return row?.id ?? null;
}

// ---------------------------------------------------------------------------------------
// Escritura, con el vehículo bloqueado: dos altas del mismo año, o dos pagos, van una detrás de otra.

const yearTaken = async (tx: TenantDb, vehicleId: string, year: number): Promise<boolean> =>
  (await tx.selectFrom("vehicles_tax_payment").select("id").where("vehicleId", "=", vehicleId).where("year", "=", year).executeTakeFirst()) !== undefined;

/** El coste de uno pagado; pendiente, ninguno. Con los justificantes ya enlazados. */
async function syncTaxCost(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, id: string, fields: Fields, before: Fields | null, options: In["taxPayments"]["pay"]["cost"], t: Translate): Promise<Cost | null> {
  const settings = await readSettings(tx);
  const profile = countryProfile(settings.countryProfile).key;
  const describe = (year: number) => t(`vehicles.cost.taxPayment.${profile}`, { year: String(year), vehicle: vehicle.name });
  return syncCost(
    ctx,
    tx,
    {
      entity: "taxPayment",
      id,
      vehicleId: vehicle.id,
      before: before === null || before.paidOn === null ? null : { amountCents: before.amountCents, date: before.paidOn, description: describe(before.year) },
      amountCents: fields.paidOn === null ? null : fields.amountCents,
      date: fields.paidOn ?? "",
      description: describe(fields.year),
      options,
      createExpenseByDefault: settings.createExpenseByDefault.taxPayment,
    },
    t,
  );
}

const eventOf = (vehicle: VehicleRow, id: string, year: number) => ({
  payload: { vehicleId: vehicle.id, taxPaymentId: id, year },
  options: { ref: refOf("taxPayment", id), summaryParams: { year: String(year), vehicle: vehicle.name } },
});

/** El pendiente del año siguiente al que se acaba de pagar (RF-VEH-25 b), si hace falta. */
async function createNext(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, paid: Fields): Promise<string | null> {
  const year = paid.year + 1;
  // Al apuntar años pasados no se inventa como pendiente otro que ya pasó.
  if (year < Number(todayOf(ctx).slice(0, 4))) return null;
  if (!vehicle.hasTax || vehicle.isTaxExempt || year > LAST_YEAR || (await yearTaken(tx, vehicle.id, year))) return null;
  const id = createId();
  await tx
    .insertInto("vehicles_tax_payment")
    .values({
      id,
      vehicleId: vehicle.id,
      year,
      amountCents: paid.amountCents,
      isAmountEstimated: true,
      dueDate: paid.dueDate === null ? null : addToPlainDate(paid.dueDate, { years: 1 }),
      municipality: paid.municipality,
      createdByMemberId: ctx.member.id,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .execute();
  // Consecuencia del pago, que ya sale en la actividad.
  const event = eventOf(vehicle, id, year);
  await emit(ctx, "vehicles.taxPayment.created", event.payload, { tx, ...event.options, audit: false });
  return id;
}

async function paidDetail(ctx: HouseholdContext, vehicleId: string, id: string, nextId: string | null, t: Translate, cost: Cost | null): Promise<Out["taxPayments"]["pay"]> {
  const [next] = nextId === null ? [] : await toTaxes(ctx, await readVehicle(ctx, vehicleId), [await taxOf(ctx.db, vehicleId, nextId)]);
  return { ...(await detail(ctx, vehicleId, id, t, cost)), next: next ?? null };
}

const amountMissing = () => invalid("amountCents", "Indica cuánto se ha pagado");

export async function createTax(ctx: HouseholdContext, input: In["taxPayments"]["create"], t: Translate): Promise<Out["taxPayments"]["create"]> {
  requirePermission(ctx, "vehicles.record.create");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId, "hasTax");
    if (vehicle.isTaxExempt) throw sectionDisabled();
    if (await yearTaken(tx, vehicle.id, input.year)) throw taxYearExists();
    const fields: Fields = {
      year: input.year,
      amountCents: input.amountCents ?? null,
      isAmountEstimated: false,
      dueDate: input.dueDate ?? null,
      paidOn: input.paidOn === undefined ? null : doneDay(ctx, input.paidOn, "paidOn"),
      municipality: input.municipality ?? null,
      notes: input.notes ?? null,
    };
    if (fields.paidOn !== null && fields.amountCents === null) throw amountMissing();
    const id = createId();
    await tx.insertInto("vehicles_tax_payment").values({ id, vehicleId: vehicle.id, ...fields, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now }).execute();
    await setAttachments(ctx, tx, refOf("taxPayment", id), { receipt: input.receiptAttachmentIds });
    const cost = await syncTaxCost(ctx, tx, vehicle, id, fields, null, input.cost, t);
    const paid = fields.paidOn !== null;
    const { payload, options } = eventOf(vehicle, id, fields.year);
    await emit(ctx, "vehicles.taxPayment.created", payload, { tx, ...options, audit: !paid });
    if (paid) await emit(ctx, "vehicles.taxPayment.paid", payload, { tx, ...options });
    const nextId = paid ? await createNext(ctx, tx, vehicle, fields) : null;
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    return paidDetail({ ...ctx, db: tx }, vehicle.id, id, nextId, t, cost);
  });
}

/** Lo marca como pagado: registra su coste, cierra su aviso y deja pendiente el año siguiente. Repetido, no cambia nada. */
export async function payTax(ctx: HouseholdContext, input: In["taxPayments"]["pay"], t: Translate): Promise<Out["taxPayments"]["pay"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await taxOf(tx, vehicle.id, input.taxPaymentId);
    if (row.paidOn !== null) return paidDetail(inTx, vehicle.id, row.id, null, t, null);
    const fields: Fields = { ...row, amountCents: input.amountCents ?? row.amountCents, isAmountEstimated: false, paidOn: doneDay(ctx, input.paidOn, "paidOn") };
    if (fields.amountCents === null) throw amountMissing();
    await tx.updateTable("vehicles_tax_payment").set({ amountCents: fields.amountCents, isAmountEstimated: false, paidOn: fields.paidOn, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    await setAttachments(ctx, tx, refOf("taxPayment", row.id), { receipt: input.receiptAttachmentIds });
    const cost = await syncTaxCost(ctx, tx, vehicle, row.id, fields, row, input.cost, t);
    const { payload, options } = eventOf(vehicle, row.id, row.year);
    await emit(ctx, "vehicles.taxPayment.paid", payload, { tx, ...options });
    const nextId = await createNext(ctx, tx, vehicle, fields);
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    return paidDetail(inTx, vehicle.id, row.id, nextId, t, cost);
  });
}

/** También en un vehículo ya exento o sin la sección: es corregir su historial. */
export async function updateTax(ctx: HouseholdContext, input: In["taxPayments"]["update"], t: Translate): Promise<Out["taxPayments"]["update"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await taxOf(tx, vehicle.id, input.taxPaymentId);
    if (input.paidOn != null && row.paidOn === null) throw invalid("paidOn", "Aún no está pagado: márcalo como pagado");
    const wanted: Fields = {
      year: input.year ?? row.year,
      amountCents: input.amountCents === undefined ? row.amountCents : input.amountCents,
      // Enviar el importe, aunque sea el mismo, lo confirma.
      isAmountEstimated: input.amountCents === undefined && row.isAmountEstimated,
      dueDate: input.dueDate === undefined ? row.dueDate : input.dueDate,
      paidOn: input.paidOn === undefined ? row.paidOn : input.paidOn === null ? null : doneDay(ctx, input.paidOn, "paidOn"),
      municipality: input.municipality === undefined ? row.municipality : input.municipality,
      notes: input.notes === undefined ? row.notes : input.notes,
    };
    if (wanted.paidOn !== null && wanted.amountCents === null) throw amountMissing();
    if (wanted.year !== row.year && (await yearTaken(tx, vehicle.id, wanted.year))) throw taxYearExists();
    const ref = refOf("taxPayment", row.id);
    const source = sourceOf(ctx, tx);
    const changes = changedFields(row, wanted);
    const filesChanged = await setAttachments(ctx, tx, ref, { receipt: input.receiptAttachmentIds });
    const changed = Object.keys(changes).length > 0 || filesChanged;
    if (changed) await tx.updateTable("vehicles_tax_payment").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const cost = await syncTaxCost(ctx, tx, vehicle, row.id, wanted, row, input.cost, t);
    if (changed || cost) {
      const { payload, options } = eventOf(vehicle, row.id, wanted.year);
      await emit(ctx, "vehicles.taxPayment.updated", payload, { tx, ...options });
    }
    if (row.paidOn !== null && wanted.paidOn === null && wanted.dueDate !== null) {
      const profile = countryProfile((await readSettings(tx)).countryProfile).key;
      await revive(source, { ref, kind: REMINDER.tax, dedupeKey: taxKey(row.id), titleKey: `vehicles.reminder.tax.${profile}`, titleParams: { vehicle: vehicle.name, year: wanted.year }, dueDate: wanted.dueDate });
    }
    await refreshVehicle(source, vehicle.id);
    return detail({ ...ctx, db: tx }, vehicle.id, row.id, t, cost);
  });
}

export async function removeTax(ctx: HouseholdContext, input: In["taxPayments"]["remove"] & RemoveOptions, _t: Translate): Promise<Out["taxPayments"]["remove"]> {
  requirePermission(ctx, "vehicles.record.delete");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await taxOf(tx, vehicle.id, input.taxPaymentId);
    requireDeleteRecord(ctx, row);
    const ref = refOf("taxPayment", row.id);
    const source = sourceOf(ctx, tx);
    await dropCost(ctx, tx, "taxPayment", row.id, input.deleteExpense);
    await unlinkAll(ctx, tx, ref);
    await tx.deleteFrom("vehicles_tax_payment").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, ref, { tx });
    const { payload, options } = eventOf(vehicle, row.id, row.year);
    await emit(ctx, "vehicles.taxPayment.deleted", payload, { tx, ...options });
    await cancelForFrom(source, ref);
    await refreshVehicle(source, vehicle.id);
  });
  return { id: input.taxPaymentId, deleted: true };
}
