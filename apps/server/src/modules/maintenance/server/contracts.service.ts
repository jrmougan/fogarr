import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { contractDetailFields, nextRenewalDate } from "@fogarr/module-maintenance/domain/contracts";
import type { ContractDetails } from "@fogarr/module-maintenance/domain/types";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";
import { ConflictError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { assertContact } from "@/core/contacts";
import { countExpenseDocuments, lockCostSource, removeCost } from "@/core/costs";
import { jsonb, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { releaseAttachments, setAttachments } from "./attachment-links";
import { billQuery, billsByYear, LATEST_BILLS_FIRST, toBills } from "./bill-records";
import { sourceOf } from "./common";
import { billRef, contractQuery, contractRef, detailsOfKind, syncContractReminders, toContractSummaries, type ContractRow } from "./contract-records";
import { contractEnded, contractRenewalChanged, contractWithoutRenewal, invalid, notFound } from "./errors";
import { usableAsset, usableProperty } from "./property-refs";
import { assertActiveMembers } from "./task-records";

// Contratos y suministros (RF-MAN-45 y RF-MAN-46). La actividad la ve también quien no puede leer
// contratos y el núcleo no la filtra por permiso: ni el nombre, ni el número, ni importes van en
// ella, solo que se tocó «un contrato» y qué fechas o condiciones cambiaron.

type In = InferContractRouterInputs<typeof maintenanceContract>["contracts"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["contracts"];
/** Con `limit` ya convertido a número por el contrato. */
type ListInput = Omit<In["list"], "limit"> & { limit?: number | undefined };

const RECENT_BILLS = 12;
const LAST_DATE = "2199-12-31";

/**
 * Por renovación, y al final los que no tienen. El cursor es el `id` del último: no usa `keysetPage`
 * porque la fecha puede ser nula. Los de una vivienda archivada solo salen si se pide esa vivienda.
 */
export async function listContracts(ctx: HouseholdContext, input: ListInput, _t: Translate): Promise<Out["list"]> {
  requirePermission(ctx, "maintenance.contract.read");
  const { propertyId, kind, contactId, cursor, status = "ACTIVE" } = input;
  let query = contractQuery(ctx.db);
  if (status !== "ALL") query = query.where("status", "=", status);
  if (propertyId !== undefined) query = query.where("propertyId", "=", propertyId);
  else query = query.where("propertyId", "in", (eb) => eb.selectFrom("maintenance_property").select("id").where("archivedAt", "is", null));
  if (kind !== undefined) query = query.where("kind", "=", kind);
  if (contactId !== undefined) query = query.where("contactId", "=", contactId);
  if (cursor !== undefined) {
    const last = await ctx.db.selectFrom("maintenance_contract").select(["id", "renewalDate"]).where("id", "=", cursor).executeTakeFirst();
    if (!last) return { items: [], nextCursor: null };
    const { renewalDate } = last;
    query = query.where((eb) =>
      renewalDate === null
        ? eb.and([eb("renewalDate", "is", null), eb("id", ">", last.id)])
        : eb.or([eb("renewalDate", ">", renewalDate), eb.and([eb("renewalDate", "=", renewalDate), eb("id", ">", last.id)]), eb("renewalDate", "is", null)]),
    );
  }
  const rows = await query
    .orderBy("renewalDate", (order) => order.asc().nullsLast())
    .orderBy("id")
    .limit((input.limit ?? DEFAULT_PAGE_LIMIT) + 1)
    .execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toContractSummaries(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getContract(ctx: HouseholdContext, input: { contractId: string }, _t: Translate): Promise<Out["get"]> {
  requirePermission(ctx, "maintenance.contract.read");
  const row = await contractQuery(ctx.db).where("id", "=", input.contractId).executeTakeFirst();
  const [summary] = row ? await toContractSummaries(ctx, [row]) : [];
  if (!row || !summary) throw notFound("Contrato");
  const covered = row.coveredAssetId === null ? undefined : await ctx.db.selectFrom("maintenance_asset").select("name").where("id", "=", row.coveredAssetId).executeTakeFirst();
  let recent = billQuery(ctx.db).where("contractId", "=", row.id).limit(RECENT_BILLS);
  for (const { column, direction } of LATEST_BILLS_FIRST) recent = recent.orderBy(column, direction);
  const bills = await ctx.db.selectFrom("maintenance_contract_bill").select("id").where("contractId", "=", row.id).execute();
  return {
    ...summary,
    contractNumber: row.contractNumber,
    holderMemberId: row.holderMemberId,
    holderName: row.holderName,
    startDate: row.startDate,
    termMonths: row.termMonths,
    noticeDays: row.noticeDays,
    commitmentEndDate: row.commitmentEndDate,
    coveredAssetId: row.coveredAssetId,
    coveredAssetName: covered?.name ?? null,
    details: detailsOfKind(row.kind, row.details),
    notes: row.notes,
    recentBills: await toBills(ctx, await recent.execute()),
    billCount: bills.length,
    ...(ctx.can("maintenance.contract.delete") ? { expenseDocumentCount: await countExpenseDocuments(ctx.db, "maintenance", { entityType: "contractBill", sourceIds: bills.map((bill) => bill.id) }) } : {}),
    byYear: await billsByYear(ctx, row.id),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------------------
// Validación

/** Los datos enviados son del tipo; un campo de otro, 422. */
function assertDetails(kind: string, sent: ContractDetails): void {
  const allowed: readonly string[] = contractDetailFields(kind);
  const extra = Object.entries(sent).find(([field, value]) => value !== undefined && !allowed.includes(field));
  if (extra) throw invalid("details", `«${extra[0]}» no es un dato de este tipo de contrato`);
}

/** Un miembro activo o un texto: poner uno vacía el otro. */
async function holderOf(tx: TenantDb, input: Pick<In["update"], "holderMemberId" | "holderName">, current: Pick<ContractRow, "holderMemberId" | "holderName">) {
  if (input.holderMemberId && input.holderName) throw invalid("holderName", "El titular es un miembro o un texto, no los dos");
  if (input.holderMemberId) {
    if (input.holderMemberId !== current.holderMemberId) await assertActiveMembers(tx, [input.holderMemberId], "holderMemberId");
    return { holderMemberId: input.holderMemberId, holderName: null };
  }
  if (input.holderName) return { holderMemberId: null, holderName: input.holderName };
  return {
    holderMemberId: input.holderMemberId === undefined ? current.holderMemberId : null,
    holderName: input.holderName === undefined ? current.holderName : null,
  };
}

/** Sin retirar, y sujeto hasta el final. La vivienda la comprueba quien llama. */
async function coverableAsset(ctx: HouseholdContext, tx: TenantDb, assetId: string) {
  const asset = await usableAsset(ctx, tx, assetId, { allowRetired: true });
  const { status } = await tx.selectFrom("maintenance_asset").select("status").where("id", "=", asset.id).executeTakeFirstOrThrow();
  if (status === "RETIRED") throw invalid("coveredAssetId", "El elemento está retirado");
  return asset;
}

/**
 * El contrato bloqueado, con su vivienda (y `propertyId`, si va a pasar a otra) sujeta antes: quien
 * archiva una vivienda la bloquea y después toca los avisos de sus contratos.
 */
async function lockContract(tx: TenantDb, contractId: string, propertyId?: string): Promise<ContractRow> {
  const facts = await tx.selectFrom("maintenance_contract").select("propertyId").where("id", "=", contractId).executeTakeFirst();
  if (!facts) throw notFound("Contrato");
  await tx
    .selectFrom("maintenance_property")
    .select("id")
    .where("id", "in", [facts.propertyId, ...(propertyId === undefined ? [] : [propertyId])])
    .orderBy("id")
    .forKeyShare()
    .execute();
  const row = await contractQuery(tx).where("id", "=", contractId).forUpdate().executeTakeFirst();
  if (!row) throw notFound("Contrato");
  if (row.propertyId !== facts.propertyId) throw new ConflictError("El contrato acaba de cambiar de vivienda: vuelve a intentarlo");
  return row;
}

// ---------------------------------------------------------------------------------------
// Escrituras

export async function createContract(ctx: HouseholdContext, input: In["create"], t: Translate): Promise<Out["create"]> {
  requirePermission(ctx, "maintenance.contract.create");
  if (input.amountCents !== undefined) requirePermission(ctx, "maintenance.intervention.readCosts");
  assertDetails(input.kind, input.details ?? {});
  const contractId = createId();
  await ctx.db.transaction(async (tx) => {
    const asset = input.coveredAssetId ? await coverableAsset(ctx, tx, input.coveredAssetId) : null;
    const property = await usableProperty(ctx, tx, input.propertyId ?? asset?.propertyId);
    if (asset && asset.propertyId !== property.id) throw invalid("coveredAssetId", "El elemento no es de esa vivienda");
    if (input.contactId) await assertContact({ ...ctx, db: tx }, input.contactId);
    const holder = await holderOf(tx, input, { holderMemberId: null, holderName: null });
    await tx
      .insertInto("maintenance_contract")
      .values({
        id: contractId,
        propertyId: property.id,
        kind: input.kind,
        name: input.name,
        contactId: input.contactId ?? null,
        contractNumber: input.contractNumber ?? null,
        ...holder,
        startDate: input.startDate ?? null,
        renewalDate: input.renewalDate ?? null,
        autoRenews: input.autoRenews ?? true,
        termMonths: input.termMonths ?? 12,
        noticeDays: input.noticeDays ?? 0,
        commitmentEndDate: input.commitmentEndDate ?? null,
        billingPeriod: input.billingPeriod ?? null,
        amountCents: input.amountCents ?? null,
        coveredAssetId: asset?.id ?? null,
        details: jsonb(detailsOfKind(input.kind, input.details ?? {})),
        notes: input.notes ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .execute();
    await setAttachments(ctx, tx, contractRef(contractId), { document: input.documentAttachmentIds });
    await syncContractReminders(sourceOf(ctx, tx), [contractId]);
    await emit(ctx, "maintenance.contract.created", { contractId, kind: input.kind, ...(input.renewalDate ? { renewalDate: input.renewalDate } : {}) }, { tx, ref: contractRef(contractId) });
  });
  return getContract(ctx, { contractId }, t);
}

/** Lo que la actividad dice que cambió, con su valor. */
const TRACKED = ["kind", "startDate", "renewalDate", "autoRenews", "termMonths", "noticeDays", "commitmentEndDate", "billingPeriod"] as const;

/** Cambia lo enviado, también de uno dado de baja. Mover la renovación mueve el mismo aviso. */
export async function updateContract(ctx: HouseholdContext, input: In["update"], t: Translate): Promise<Out["update"]> {
  requirePermission(ctx, "maintenance.contract.update");
  if (input.amountCents !== undefined) requirePermission(ctx, "maintenance.intervention.readCosts");
  await ctx.db.transaction(async (tx) => {
    const facts = await tx.selectFrom("maintenance_contract").select(["propertyId", "coveredAssetId"]).where("id", "=", input.contractId).executeTakeFirst();
    if (!facts) throw notFound("Contrato");
    const moving = input.propertyId !== undefined && input.propertyId !== facts.propertyId;
    const covering = Boolean(input.coveredAssetId) && input.coveredAssetId !== facts.coveredAssetId;
    // El elemento, antes que la vivienda; solo se comprueba lo que cambia: el que ya cubría ha
    // podido retirarse o mudarse después.
    const coveredId = input.coveredAssetId === undefined ? facts.coveredAssetId : input.coveredAssetId;
    let assetProperty: string | null = null;
    if (coveredId !== null && covering) assetProperty = (await coverableAsset(ctx, tx, coveredId)).propertyId;
    else if (coveredId !== null && moving) assetProperty = (await usableAsset(ctx, tx, coveredId, { allowRetired: true })).propertyId;
    if (moving) await usableProperty(ctx, tx, input.propertyId);
    const row = await lockContract(tx, input.contractId, input.propertyId);
    const propertyId = input.propertyId ?? row.propertyId;
    if (assetProperty !== null && assetProperty !== propertyId) throw invalid(covering ? "coveredAssetId" : "propertyId", "El elemento cubierto no es de esa vivienda");
    if (input.contactId && input.contactId !== row.contactId) await assertContact({ ...ctx, db: tx }, input.contactId);

    const kind = input.kind ?? row.kind;
    if (input.details) assertDetails(kind, input.details);
    const wanted = {
      propertyId,
      kind,
      name: input.name ?? row.name,
      contactId: input.contactId === undefined ? row.contactId : input.contactId,
      contractNumber: input.contractNumber === undefined ? row.contractNumber : input.contractNumber,
      ...(await holderOf(tx, input, row)),
      startDate: input.startDate === undefined ? row.startDate : input.startDate,
      renewalDate: input.renewalDate === undefined ? row.renewalDate : input.renewalDate,
      autoRenews: input.autoRenews ?? row.autoRenews,
      termMonths: input.termMonths ?? row.termMonths,
      noticeDays: input.noticeDays ?? row.noticeDays,
      commitmentEndDate: input.commitmentEndDate === undefined ? row.commitmentEndDate : input.commitmentEndDate,
      billingPeriod: input.billingPeriod === undefined ? row.billingPeriod : input.billingPeriod,
      amountCents: input.amountCents === undefined ? row.amountCents : input.amountCents,
      coveredAssetId: input.coveredAssetId === undefined ? row.coveredAssetId : input.coveredAssetId,
      notes: input.notes === undefined ? row.notes : input.notes,
    };
    // Al cambiar de tipo se quitan los datos que el nuevo no tiene.
    const details = jsonb(detailsOfKind(kind, input.details ?? row.details));
    const changed =
      (Object.keys(wanted) as Array<keyof typeof wanted>).some((key) => wanted[key] !== row[key]) || details !== jsonb(detailsOfKind(row.kind, row.details));
    if (changed) await tx.updateTable("maintenance_contract").set({ ...wanted, details, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    const attached = await setAttachments(ctx, tx, contractRef(row.id), { document: input.documentAttachmentIds });
    if (!changed && !attached) return;
    if (!changed) await tx.updateTable("maintenance_contract").set({ updatedAt: ctx.now }).where("id", "=", row.id).execute();
    await syncContractReminders(sourceOf(ctx, tx), [row.id]);
    const shown = TRACKED.filter((key) => wanted[key] !== row[key]);
    const changes = Object.fromEntries(shown.map((key) => [key, { from: row[key], to: wanted[key] }]));
    await emit(ctx, "maintenance.contract.updated", { contractId: row.id }, { tx, ref: contractRef(row.id), ...(shown.length > 0 ? { changes } : {}) });
  });
  return getContract(ctx, input, t);
}

/** Con el contrato ya bloqueado: guarda, pone al día los avisos y lo anuncia. */
async function save(ctx: HouseholdContext, tx: TenantDb, contractId: string, set: Partial<Pick<ContractRow, "renewalDate" | "amountCents" | "status" | "endedOn">>): Promise<void> {
  await tx.updateTable("maintenance_contract").set({ ...set, updatedAt: ctx.now }).where("id", "=", contractId).execute();
  await syncContractReminders(sourceOf(ctx, tx), [contractId]);
}

/**
 * Adelanta la renovación un periodo o hasta la fecha indicada (RF-MAN-46 c). Se compara con la que
 * se vio, ya bloqueado: dos personas que renuevan a la vez la adelantan una sola vez.
 */
export async function renewContract(ctx: HouseholdContext, input: In["renew"], t: Translate): Promise<Out["renew"]> {
  requirePermission(ctx, "maintenance.contract.update");
  if (input.amountCents !== undefined) requirePermission(ctx, "maintenance.intervention.readCosts");
  await ctx.db.transaction(async (tx) => {
    const row = await lockContract(tx, input.contractId);
    if (row.status === "ENDED") throw contractEnded();
    if (row.renewalDate === null) throw contractWithoutRenewal();
    if (row.renewalDate !== input.currentRenewalDate) throw contractRenewalChanged();
    const renewalDate = input.newRenewalDate ?? nextRenewalDate(row.renewalDate, row.termMonths);
    if (renewalDate <= row.renewalDate) throw invalid("newRenewalDate", "La renovación nueva tiene que ser posterior a la actual");
    if (renewalDate > LAST_DATE) throw invalid("newRenewalDate", "Fecha fuera de rango");
    await save(ctx, tx, row.id, { renewalDate, ...(input.amountCents === undefined ? {} : { amountCents: input.amountCents }) });
    await emit(
      ctx,
      "maintenance.contract.renewed",
      { contractId: row.id, previousRenewalDate: row.renewalDate, renewalDate },
      { tx, ref: contractRef(row.id), changes: { renewalDate: { from: row.renewalDate, to: renewalDate } } },
    );
  });
  return getContract(ctx, input, t);
}

/** Da de baja, también con fecha futura; los avisos se cancelan ya (RF-MAN-46 d). */
export async function endContract(ctx: HouseholdContext, input: In["end"], t: Translate): Promise<Out["end"]> {
  requirePermission(ctx, "maintenance.contract.update");
  await ctx.db.transaction(async (tx) => {
    const row = await lockContract(tx, input.contractId);
    if (row.status === "ENDED") throw contractEnded();
    await save(ctx, tx, row.id, { status: "ENDED", endedOn: input.endedOn });
    await emit(ctx, "maintenance.contract.ended", { contractId: row.id, endedOn: input.endedOn }, { tx, ref: contractRef(row.id) });
  });
  return getContract(ctx, input, t);
}

/** Deshace la baja. Reabrir uno activo no hace nada. */
export async function reopenContract(ctx: HouseholdContext, input: In["reopen"], t: Translate): Promise<Out["reopen"]> {
  requirePermission(ctx, "maintenance.contract.update");
  await ctx.db.transaction(async (tx) => {
    const row = await lockContract(tx, input.contractId);
    if (row.status === "ACTIVE") return;
    await save(ctx, tx, row.id, { status: "ACTIVE", endedOn: null });
    await emit(ctx, "maintenance.contract.updated", { contractId: row.id }, { tx, ref: contractRef(row.id), summaryKey: "maintenance.activity.contract.reopened" });
  });
  return getContract(ctx, input, t);
}

/** Borra el contrato con sus recibos y el coste de cada uno; sus gastos, salvo que se pida conservarlos. */
export async function removeContract(ctx: HouseholdContext, input: In["remove"], _t: Translate): Promise<Out["remove"]> {
  requirePermission(ctx, "maintenance.contract.delete");
  await ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const row = await lockContract(tx, input.contractId);
    const bills = await tx.selectFrom("maintenance_contract_bill").select("id").where("contractId", "=", row.id).orderBy("id").forUpdate().execute();
    const refs = bills.map((bill) => billRef(bill.id));
    // La clave de TODOS los costes antes que ningún gasto: es el orden del núcleo.
    for (const ref of refs) await lockCostSource(tx, ref);
    for (const ref of refs) await removeCost(inTx, ref, input.deleteExpense === undefined ? {} : { deleteExpense: input.deleteExpense });
    await releaseAttachments(ctx, tx, [...refs, contractRef(row.id)]);
    await removeDocumentsFor(ctx, [...refs, contractRef(row.id)], { tx });
    await cancelForFrom(sourceOf(ctx, tx), contractRef(row.id));
    await tx.deleteFrom("maintenance_contract").where("id", "=", row.id).execute();
    // Una sola línea en la actividad: la del contrato.
    for (const bill of bills) await emit(ctx, "maintenance.contractBill.deleted", { billId: bill.id, contractId: row.id }, { tx, ref: billRef(bill.id), audit: false });
    await emit(ctx, "maintenance.contract.deleted", { contractId: row.id }, { tx, ref: contractRef(row.id) });
  });
  return { id: input.contractId, deleted: true };
}
