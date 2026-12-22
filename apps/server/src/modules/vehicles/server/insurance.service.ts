import { lastPolicy, policiesOverlap } from "@fogarr/module-vehicles/domain/obligations";
import { daysBetween } from "@fogarr/module-vehicles/domain/odometer-rules";
import type { CostOptions, InsurancePolicy, VehicleWarning } from "@fogarr/module-vehicles/domain/types";
import type { Cost, PageQuery } from "@fogarr/core/contract";
import { ConflictError } from "@fogarr/core/kernel";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { assertContact } from "@/core/contacts";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { setAttachments } from "./attachment-links";
import { canDeleteRecord, canUpdateRecord, contactRefs, readVehicle, refOf, requireDeleteRecord, sourceOf, todayOf, writableVehicle, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { costForDetail, dropCost, syncCost } from "./cost-link";
import { invalid, notFound } from "./errors";
import { attachmentIdsOf, changedFields, revive, unlinkAll, type RemoveOptions } from "./record-support";
import { insuranceKey, refreshVehicle, REMINDER } from "./refresh";
import { readSettings } from "./read-settings";

// Pólizas de seguro (RF-VEH-23 y RF-VEH-24). El número de póliza no sale de aquí: ni en la actividad,
// ni en los avisos, ni en la descripción del coste (RNF-VEH-11).

const policyQuery = (db: TenantDb) => db.selectFrom("vehicles_insurance_policy").selectAll();
type PolicyRow = Awaited<ReturnType<ReturnType<typeof policyQuery>["executeTakeFirstOrThrow"]>>;

const LATEST_FIRST = [
  { column: "endDate", direction: "desc" },
  { column: "startDate", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

async function toPolicies(ctx: HouseholdContext, vehicle: VehicleRow, rows: readonly PolicyRow[]): Promise<InsurancePolicy[]> {
  if (rows.length === 0) return [];
  const previousIds = rows.flatMap((row) => row.previousPolicyId ?? []);
  const [contact, documents, previous] = await Promise.all([
    contactRefs(ctx, rows.flatMap((row) => [row.insurerContactId, row.assistanceContactId])),
    attachmentIdsOf(ctx, rows.map((row) => refOf("insurancePolicy", row.id)), "document"),
    previousIds.length === 0 ? [] : ctx.db.selectFrom("vehicles_insurance_policy").select(["id", "amountCents"]).where("id", "in", previousIds).execute(),
  ]);
  const premiums = new Map(previous.map((row) => [row.id, row.amountCents]));
  const today = todayOf(ctx);
  const archived = vehicle.archivedAt !== null;
  return rows.map((row) => {
    const previousCents = row.previousPolicyId === null ? null : (premiums.get(row.previousPolicyId) ?? null);
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      insurerContactId: row.insurerContactId,
      insurerContact: contact(row.insurerContactId),
      policyNumber: row.policyNumber,
      coverage: row.coverage,
      excessCents: row.excessCents,
      startDate: row.startDate,
      endDate: row.endDate,
      amountCents: row.amountCents,
      paymentFrequency: row.paymentFrequency,
      autoRenews: row.autoRenews,
      policyholderMemberId: row.policyholderMemberId,
      assistanceContactId: row.assistanceContactId,
      assistanceContact: contact(row.assistanceContactId),
      previousPolicyId: row.previousPolicyId,
      amountDeltaCents: row.amountCents === null || previousCents === null ? null : row.amountCents - previousCents,
      notes: row.notes,
      isCurrent: row.startDate <= today && today <= row.endDate,
      documentAttachmentIds: documents(refOf("insurancePolicy", row.id)),
      createdByMemberId: row.createdByMemberId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canUpdate: !archived && canUpdateRecord(ctx),
      canDelete: !archived && canDeleteRecord(ctx, row),
    };
  });
}

async function policyOf(db: TenantDb, vehicleId: string, id: string): Promise<PolicyRow> {
  const row = await policyQuery(db).where("id", "=", id).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Póliza");
  return row;
}

async function detail(ctx: HouseholdContext, vehicleId: string, id: string, t: Translate, written: Cost | null = null, warnings: VehicleWarning[] = []): Promise<Out["insurancePolicies"]["get"]> {
  const vehicle = await readVehicle(ctx, vehicleId);
  const [policy] = await toPolicies(ctx, vehicle, [await policyOf(ctx.db, vehicle.id, id)]);
  return { ...(policy as InsurancePolicy), cost: await costForDetail(ctx, "insurancePolicy", id, t, written), warnings };
}

export async function listPolicies(ctx: HouseholdContext, input: In["insurancePolicies"]["list"] & PageQuery, _t: Translate): Promise<Out["insurancePolicies"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const rows = await keysetPage(policyQuery(ctx.db).where("vehicleId", "=", vehicle.id), { table: "vehicles_insurance_policy", orderBy: LATEST_FIRST, query: input }).execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toPolicies(ctx, vehicle, page.items), nextCursor: page.nextCursor };
}

export async function getPolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["get"], t: Translate): Promise<Out["insurancePolicies"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  return detail(ctx, input.vehicleId, input.policyId, t);
}

/** Las pólizas que cubren hoy, para la ficha (RF-VEH-23). La que termina más tarde, primero. */
export async function loadCurrentPolicies(ctx: HouseholdContext, vehicleId: string): Promise<InsurancePolicy[]> {
  const today = todayOf(ctx);
  const rows = await policyQuery(ctx.db).where("vehicleId", "=", vehicleId).where("startDate", "<=", today).where("endDate", ">=", today).orderBy("endDate", "desc").orderBy("id", "desc").execute();
  return rows.length === 0 ? [] : toPolicies(ctx, await readVehicle(ctx, vehicleId), rows);
}

// ---------------------------------------------------------------------------------------
// Escritura

type Terms = Pick<
  PolicyRow,
  "insurerContactId" | "policyNumber" | "coverage" | "excessCents" | "startDate" | "endDate" | "amountCents" | "paymentFrequency" | "autoRenews" | "policyholderMemberId" | "assistanceContactId" | "notes"
>;

const isActiveMember = async (tx: TenantDb, memberId: string) => (await tx.selectFrom("core_member").select("id").where("id", "=", memberId).where("status", "=", "ACTIVE").executeTakeFirst()) !== undefined;

/** Comprueba lo que cambia respecto a `before`: lo que ya estaba guardado no se vuelve a exigir. */
async function checkTerms(ctx: HouseholdContext, tx: TenantDb, terms: Terms, before: Terms | null): Promise<void> {
  if (terms.endDate <= terms.startDate) throw invalid("endDate", "La póliza termina antes de empezar");
  if (terms.insurerContactId === null && (before === null || before.insurerContactId !== null)) throw invalid("insurerContactId", "Falta la aseguradora");
  for (const field of ["insurerContactId", "assistanceContactId"] as const) {
    const id = terms[field];
    if (id !== null && id !== before?.[field]) await assertContact({ ...ctx, db: tx }, id);
  }
  const holder = terms.policyholderMemberId;
  if (holder !== null && holder !== before?.policyholderMemberId && !(await isActiveMember(tx, holder))) throw invalid("policyholderMemberId", "No es un miembro activo del hogar");
}

const policyFacts = (tx: TenantDb, vehicleId: string) => tx.selectFrom("vehicles_insurance_policy").select(["id", "startDate", "endDate"]).where("vehicleId", "=", vehicleId).orderBy("id").execute();

/** Cambiar de compañía solapa dos pólizas: se avisa, no se impide (RF-VEH-23 d). */
async function overlapWarnings(tx: TenantDb, vehicleId: string, id: string): Promise<VehicleWarning[]> {
  const policies = await policyFacts(tx, vehicleId);
  const written = policies.find((policy) => policy.id === id);
  return written && policies.some((policy) => policy.id !== id && policiesOverlap(policy, written)) ? ["POLICY_OVERLAP"] : [];
}

async function costDescription(tx: TenantDb, t: Translate, vehicle: VehicleRow, insurerContactId: string | null): Promise<string> {
  const insurer = insurerContactId === null ? undefined : await tx.selectFrom("core_contact").select("name").where("id", "=", insurerContactId).executeTakeFirst();
  return insurer ? t("vehicles.cost.insuranceOf", { insurer: insurer.name.slice(0, 120), vehicle: vehicle.name }) : t("vehicles.cost.insurance", { vehicle: vehicle.name });
}

/**
 * El coste de la prima, en la fecha de inicio. Gastos no admite gastos futuros (como mucho, mañana) y su
 * rechazo desharía la póliza: la de un periodo que aún no ha empezado se queda sin gasto, con el
 * mismo aviso que cualquier coste que no llega a Gastos, y se pasa cuando empiece.
 */
async function syncPremium(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, id: string, terms: Terms, before: Terms | null, options: CostOptions | undefined, t: Translate): Promise<Cost | null> {
  const byDefault = (await readSettings(tx)).createExpenseByDefault.insurancePolicy;
  const future = terms.startDate > addToPlainDate(todayOf(ctx), { days: 1 });
  const born = before === null || before.amountCents === null;
  const asked = options?.createExpense ?? (born && byDefault);
  const cost = await syncCost(
    ctx,
    tx,
    {
      entity: "insurancePolicy",
      id,
      vehicleId: vehicle.id,
      before: before && { amountCents: before.amountCents, date: before.startDate, description: await costDescription(tx, t, vehicle, before.insurerContactId) },
      amountCents: terms.amountCents,
      date: terms.startDate,
      description: await costDescription(tx, t, vehicle, terms.insurerContactId),
      options: future ? { ...options, createExpense: false } : options,
      createExpenseByDefault: byDefault,
    },
    t,
  );
  return cost && future && asked && cost.status === "UNLINKED" && cost.amountCents > 0 ? { ...cost, warning: { code: "COST_NOT_LINKED", reason: "POLICY" } } : cost;
}

type PolicyInput = In["insurancePolicies"]["update"];
/** Lo enviado sobre lo que había. */
const merge = (input: Partial<PolicyInput>, base: Terms): Terms => ({
  insurerContactId: input.insurerContactId === undefined ? base.insurerContactId : input.insurerContactId,
  policyNumber: input.policyNumber === undefined ? base.policyNumber : input.policyNumber,
  coverage: input.coverage ?? base.coverage,
  excessCents: input.excessCents === undefined ? base.excessCents : input.excessCents,
  startDate: input.startDate ?? base.startDate,
  endDate: input.endDate ?? base.endDate,
  amountCents: input.amountCents === undefined ? base.amountCents : input.amountCents,
  paymentFrequency: input.paymentFrequency ?? base.paymentFrequency,
  autoRenews: input.autoRenews ?? base.autoRenews,
  policyholderMemberId: input.policyholderMemberId === undefined ? base.policyholderMemberId : input.policyholderMemberId,
  assistanceContactId: input.assistanceContactId === undefined ? base.assistanceContactId : input.assistanceContactId,
  notes: input.notes === undefined ? base.notes : input.notes,
});

/** Inserta una póliza, sea nueva o la renovación de `previous`. */
async function insertPolicy(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, terms: Terms, input: Pick<PolicyInput, "documentAttachmentIds" | "cost">, previous: PolicyRow | null, t: Translate): Promise<Out["insurancePolicies"]["create"]> {
  await checkTerms(ctx, tx, terms, null);
  const id = createId();
  const ref = refOf("insurancePolicy", id);
  await tx
    .insertInto("vehicles_insurance_policy")
    .values({ id, vehicleId: vehicle.id, ...terms, previousPolicyId: previous?.id ?? null, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
    .execute();
  await setAttachments(ctx, tx, ref, { document: input.documentAttachmentIds });
  const cost = await syncPremium(ctx, tx, vehicle, id, terms, null, input.cost, t);
  const options = { tx, ref, summaryParams: { vehicle: vehicle.name } };
  if (previous) await emit(ctx, "vehicles.insurancePolicy.renewed", { vehicleId: vehicle.id, policyId: id, previousPolicyId: previous.id }, options);
  else await emit(ctx, "vehicles.insurancePolicy.created", { vehicleId: vehicle.id, policyId: id }, options);
  const warnings = await overlapWarnings(tx, vehicle.id, id);
  await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
  return detail({ ...ctx, db: tx }, vehicle.id, id, t, cost, warnings);
}

export async function createPolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["create"], t: Translate): Promise<Out["insurancePolicies"]["create"]> {
  requirePermission(ctx, "vehicles.record.create");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId, "hasInsurance");
    const { insurerContactId, startDate, endDate } = input;
    const blank: Terms = { insurerContactId, startDate, endDate, policyNumber: null, coverage: "THIRD_PARTY", excessCents: null, amountCents: null, paymentFrequency: "ANNUAL", autoRenews: true, policyholderMemberId: null, assistanceContactId: null, notes: null };
    return insertPolicy(ctx, tx, vehicle, merge(input, blank), input, null, t);
  });
}

/** Último día de un periodo tan largo como el de `policy` que empieza en `startDate`: en meses si los tiene justos. */
function sameLengthEnd(policy: Pick<PolicyRow, "startDate" | "endDate">, startDate: PlainDate): PlainDate {
  const days = daysBetween(policy.startDate, policy.endDate);
  const months = Math.round(days / (365.25 / 12));
  // Se escriben de las dos maneras: «del 1 de enero al 31 de diciembre» y «del 1 de enero al 1 de enero».
  const after = addToPlainDate(policy.startDate, { months });
  const exact = months > 0 && (after === policy.endDate || after === addToPlainDate(policy.endDate, { days: 1 }));
  return exact ? addToPlainDate(addToPlainDate(startDate, { months }), { days: -1 }) : addToPlainDate(startDate, { days });
}

/**
 * Crea la póliza del periodo siguiente (RF-VEH-24) copiando los datos, no la prima ni los documentos. Una
 * póliza se renueva una vez: la segunda es un 409, porque repetirla dejaría dos y dos gastos.
 */
export async function renewPolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["renew"], t: Translate): Promise<Out["insurancePolicies"]["renew"]> {
  requirePermission(ctx, "vehicles.record.create");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId, "hasInsurance");
    const previous = await policyOf(tx, vehicle.id, input.policyId);
    const renewed = await tx.selectFrom("vehicles_insurance_policy").select("id").where("previousPolicyId", "=", previous.id).executeTakeFirst();
    if (renewed) throw new ConflictError("Esa póliza ya está renovada");
    const startDate = input.startDate ?? addToPlainDate(previous.endDate, { days: 1 });
    // El tomador que ya no está en el hogar no pasa a la nueva.
    const holder = previous.policyholderMemberId !== null && (await isActiveMember(tx, previous.policyholderMemberId)) ? previous.policyholderMemberId : null;
    const base: Terms = { ...merge({}, previous), startDate, endDate: sameLengthEnd(previous, startDate), amountCents: null, policyholderMemberId: holder };
    return insertPolicy(ctx, tx, vehicle, merge(input, base), input, previous, t);
  });
}

type LastFacts = Awaited<ReturnType<typeof policyFacts>>;
/** Corregir o borrar la que daba el relevo devuelve el aviso a la que vuelve a ser la última. */
async function reviveLast(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, before: LastFacts): Promise<void> {
  const last = lastPolicy(await policyFacts(tx, vehicle.id));
  if (!last || last.id === lastPolicy(before)?.id) return;
  await revive(sourceOf(ctx, tx), { ref: refOf("insurancePolicy", last.id), kind: REMINDER.insurance, dedupeKey: insuranceKey(last.id), titleKey: "vehicles.reminder.insurance", titleParams: { vehicle: vehicle.name }, dueDate: last.endDate });
}

export async function updatePolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["update"], t: Translate): Promise<Out["insurancePolicies"]["update"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await policyOf(tx, vehicle.id, input.policyId);
    const terms = merge(input, row);
    await checkTerms(ctx, tx, terms, row);
    const before = await policyFacts(tx, vehicle.id);
    const ref = refOf("insurancePolicy", row.id);
    const changes = changedFields(row, terms);
    const filesChanged = await setAttachments(ctx, tx, ref, { document: input.documentAttachmentIds });
    if (Object.keys(changes).length > 0 || filesChanged) await tx.updateTable("vehicles_insurance_policy").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const cost = await syncPremium(ctx, tx, vehicle, row.id, terms, row, input.cost, t);
    if (Object.keys(changes).length > 0 || filesChanged || cost) await emit(ctx, "vehicles.insurancePolicy.updated", { vehicleId: vehicle.id, policyId: row.id }, { tx, ref, summaryParams: { vehicle: vehicle.name } });
    const moved = "startDate" in changes || "endDate" in changes;
    const warnings = moved ? await overlapWarnings(tx, vehicle.id, row.id) : [];
    if (moved) await reviveLast(ctx, tx, vehicle, before);
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    return detail({ ...ctx, db: tx }, vehicle.id, row.id, t, cost, warnings);
  });
}

export async function removePolicy(ctx: HouseholdContext, input: In["insurancePolicies"]["remove"] & RemoveOptions, _t: Translate): Promise<Out["insurancePolicies"]["remove"]> {
  requirePermission(ctx, "vehicles.record.delete");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await policyOf(tx, vehicle.id, input.policyId);
    requireDeleteRecord(ctx, row);
    const before = await policyFacts(tx, vehicle.id);
    const ref = refOf("insurancePolicy", row.id);
    const source = sourceOf(ctx, tx);
    await dropCost(ctx, tx, "insurancePolicy", row.id, input.deleteExpense);
    await unlinkAll(ctx, tx, ref);
    await tx.deleteFrom("vehicles_insurance_policy").where("id", "=", row.id).execute();
    await emit(ctx, "vehicles.insurancePolicy.deleted", { vehicleId: vehicle.id, policyId: row.id }, { tx, ref, summaryParams: { vehicle: vehicle.name } });
    await cancelForFrom(source, ref);
    await reviveLast(ctx, tx, vehicle, before);
    await refreshVehicle(source, vehicle.id);
  });
  return { id: input.policyId, deleted: true };
}
