import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import type { PageQuery } from "@fogarr/core/contract";
import type { InterventionListInput } from "@fogarr/module-maintenance/domain/types";
import { ConflictError } from "@fogarr/core/kernel";
import { listFor, unlink } from "@/core/attachments";
import { assertContact } from "@/core/contacts";
import { recordCost, removeCost, updateCost } from "@/core/costs";
import { keysetPage, sumInt, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { setAttachments } from "./attachment-links";
import { canReadCosts, todayOf } from "./common";
import { invalid, notFound } from "./errors";
import { historyPage } from "./history";
import {
  assertPerformer,
  COST_CATEGORY,
  costSubject,
  interventionDetail,
  interventionQuery,
  interventionRef,
  performedDay,
  recordInterventionWithCost,
  toInterventions,
  type InterventionRow,
} from "./intervention-records";
import { lockIssue } from "./issue-records";
import { usableAsset, usableProperty } from "./property-refs";

type In = InferContractRouterInputs<typeof maintenanceContract>;
type Out = InferContractRouterOutputs<typeof maintenanceContract>;

/** De lo último a lo más antiguo; a igual día, lo último que se apuntó. */
const LATEST_FIRST = [
  { column: "performedOn", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

/** ÚNICO filtro de la lista y de su total. */
function matching(db: TenantDb, filter: InterventionListInput) {
  let query = db.selectFrom("maintenance_intervention");
  const { propertyId, assetId, taskId, issueId, contactId, kind, from, to } = filter;
  if (propertyId !== undefined) query = query.where("propertyId", "=", propertyId);
  if (assetId !== undefined) query = query.where("assetId", "=", assetId);
  if (taskId !== undefined) query = query.where("taskId", "=", taskId);
  if (issueId !== undefined) query = query.where("issueId", "=", issueId);
  if (contactId !== undefined) query = query.where("contactId", "=", contactId);
  if (kind !== undefined) query = query.where("kind", "=", kind);
  if (from !== undefined) query = query.where("performedOn", ">=", from);
  if (to !== undefined) query = query.where("performedOn", "<=", to);
  return query;
}

/** Historial de un elemento (RF-MAN-40): sus trabajos y, con permiso para verlas, sus incidencias. */
export async function getAssetHistory(ctx: HouseholdContext, input: PageQuery & { assetId: string }, _t: Translate): Promise<Out["assets"]["history"]> {
  requirePermission(ctx, "maintenance.asset.read");
  requirePermission(ctx, "maintenance.intervention.read");
  const asset = await ctx.db.selectFrom("maintenance_asset").select("id").where("id", "=", input.assetId).executeTakeFirst();
  if (!asset) throw notFound("Elemento");
  return historyPage(ctx, { assetId: asset.id }, input);
}

export async function listInterventions(ctx: HouseholdContext, input: PageQuery & InterventionListInput, _t: Translate): Promise<Out["interventions"]["list"]> {
  requirePermission(ctx, "maintenance.intervention.read");
  const ids = matching(ctx.db, input).select("id");
  const rows = await keysetPage(interventionQuery(ctx.db).where("id", "in", ids), { table: "maintenance_intervention", orderBy: LATEST_FIRST, query: input }).execute();
  const page = toPage(rows, input, (row) => row);
  const total = canReadCosts(ctx) ? await matching(ctx.db, input).select((eb) => sumInt(eb, "costCents").as("totalCents")).executeTakeFirstOrThrow() : null;
  return { items: await toInterventions(ctx, page.items), nextCursor: page.nextCursor, totalCostCents: total?.totalCents ?? null, currency: ctx.household.currency };
}

export async function getIntervention(ctx: HouseholdContext, input: In["interventions"]["get"], t: Translate): Promise<Out["interventions"]["get"]> {
  requirePermission(ctx, "maintenance.intervention.read");
  return interventionDetail(ctx, input.interventionId, t);
}

/**
 * Registra un trabajo hecho (RF-MAN-39). Sin fecha, hoy; sin decir quién, lo hizo quien lo apunta,
 * salvo que se indique un contacto. Se admite un elemento ya retirado (apuntar tarde lo que se le
 * hizo), pero no una vivienda archivada. El de una incidencia hereda su vivienda y su elemento. Con `options.id` (el que MCP deriva de su
 * `idempotencyKey`), repetir el alta devuelve la que ya se creó.
 */
export async function createIntervention(ctx: HouseholdContext, input: In["interventions"]["create"], t: Translate, options: { id?: string | undefined } = {}): Promise<Out["interventions"]["create"]> {
  requirePermission(ctx, "maintenance.intervention.create");
  if (input.cost) requirePermission(ctx, "maintenance.intervention.readCosts");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    if (options.id !== undefined) {
      const existing = await interventionQuery(tx).where("id", "=", options.id).executeTakeFirst();
      if (existing) {
        if (existing.createdByMemberId !== ctx.member.id || existing.title !== input.title) throw new ConflictError("Ese identificador ya está en uso");
        return interventionDetail(inTx, existing.id, t);
      }
    }
    // Bloqueada, con su elemento y su vivienda: nadie la mueve mientras se copian.
    const issue = input.issueId === undefined ? null : await lockIssue(tx, input.issueId);
    if (issue && input.assetId !== undefined && input.assetId !== issue.assetId) throw invalid("assetId", "La incidencia no es de ese elemento");
    if (issue && input.propertyId !== undefined && input.propertyId !== issue.propertyId) throw invalid("propertyId", "La incidencia es de otra vivienda");
    const assetId = issue ? issue.assetId : (input.assetId ?? null);
    const asset = assetId === null ? null : await usableAsset(ctx, tx, assetId, { allowRetired: true });
    if (asset && input.propertyId !== undefined && input.propertyId !== asset.propertyId) throw invalid("propertyId", "El elemento está en otra vivienda");
    const property = await usableProperty(ctx, tx, issue?.propertyId ?? asset?.propertyId ?? input.propertyId);
    if (input.contactId) await assertContact(inTx, input.contactId);
    const { id, cost } = await recordInterventionWithCost(
      ctx,
      tx,
      {
        kind: input.kind ?? "OTHER",
        title: input.title,
        propertyId: property.id,
        assetId: asset?.id ?? null,
        issueId: issue?.id ?? null,
        performedOn: input.performedOn ?? todayOf(ctx),
        performedByMemberId: input.performedByMemberId === undefined ? (input.contactId ? null : ctx.member.id) : input.performedByMemberId,
        contactId: input.contactId ?? null,
        notes: input.notes ?? null,
        durationMinutes: input.durationMinutes ?? null,
        ...(input.invoiceAttachmentIds ? { invoiceAttachmentIds: input.invoiceAttachmentIds } : {}),
        ...(input.photoAttachmentIds ? { photoAttachmentIds: input.photoAttachmentIds } : {}),
        ...(input.cost ? { cost: input.cost } : {}),
      },
      t,
      options.id,
    );
    return withWarning(await interventionDetail(inTx, id, t), cost);
  });
}

type Detail = Out["interventions"]["get"];
/** El coste recién escrito lleva el aviso de que su gasto no se pudo crear; releído, ya no. */
export const withWarning = (detail: Detail, written: Detail["cost"]): Detail => (written && detail.cost ? { ...detail, cost: { ...detail.cost, ...(written.warning ? { warning: written.warning } : {}) } } : detail);

async function lockIntervention(tx: TenantDb, id: string): Promise<InterventionRow> {
  const row = await interventionQuery(tx).where("id", "=", id).forUpdate().executeTakeFirst();
  if (!row) throw notFound("Trabajo");
  return row;
}

/**
 * Cambia lo enviado de un trabajo. Con un coste enlazado a un gasto que no admite el cambio,
 * `COST_LOCKED_*` y no se guarda nada (apartado 8.5, regla 7). El título nuevo pasa a la descripción
 * del coste. La actividad no lleva importes: la ve también quien no puede ver costes.
 */
export async function updateIntervention(ctx: HouseholdContext, input: In["interventions"]["update"], t: Translate): Promise<Out["interventions"]["update"]> {
  requirePermission(ctx, "maintenance.intervention.update");
  if (input.cost !== undefined) requirePermission(ctx, "maintenance.intervention.readCosts");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const row = await lockIntervention(tx, input.interventionId);
    const ref = interventionRef(row.id);
    if (input.kind !== undefined && row.kind === "TASK_COMPLETION") throw invalid("kind", "El tipo de un trabajo que viene de una tarea no se cambia");
    const performedOn = input.performedOn === undefined ? row.performedOn : performedDay(ctx, input.performedOn);
    if (input.performedByMemberId !== undefined && input.performedByMemberId !== row.performedByMemberId) await assertPerformer(tx, input.performedByMemberId);
    if (input.contactId && input.contactId !== row.contactId) await assertContact(inTx, input.contactId);

    const wanted = {
      title: input.title ?? row.title,
      kind: input.kind ?? row.kind,
      performedOn,
      performedByMemberId: input.performedByMemberId === undefined ? row.performedByMemberId : input.performedByMemberId,
      contactId: input.contactId === undefined ? row.contactId : input.contactId,
      notes: input.notes === undefined ? row.notes : input.notes,
      durationMinutes: input.durationMinutes === undefined ? row.durationMinutes : input.durationMinutes,
    };
    const changedKeys = (Object.keys(wanted) as Array<keyof typeof wanted>).filter((key) => wanted[key] !== row[key]);
    let touched = changedKeys.length > 0;
    if (touched) await tx.updateTable("maintenance_intervention").set(wanted).where("id", "=", row.id).execute();
    if (input.invoiceAttachmentIds || input.photoAttachmentIds) {
      if (await setAttachments(ctx, tx, interventionRef(row.id), { invoice: input.invoiceAttachmentIds, photo: input.photoAttachmentIds })) touched = true;
    }

    let written: Detail["cost"] = null;
    let { costCents } = row;
    if (input.cost === null) {
      if (costCents !== null) await removeCost(inTx, ref, input.deleteExpense === undefined ? {} : { deleteExpense: input.deleteExpense });
      costCents = null;
    } else if (input.cost) {
      const { amountCents, date, paidByMemberId, createExpense } = input.cost;
      written =
        costCents === null
          ? await recordCost(inTx, { source: ref, subject: costSubject(row), amountCents, date: date ?? performedOn, description: wanted.title, paidByMemberId, categoryHint: COST_CATEGORY, createExpense }, t)
          : await updateCost(inTx, ref, { amountCents, paidByMemberId, createExpense: createExpense ?? false, ...(date === undefined ? {} : { date }), ...(wanted.title === row.title ? {} : { description: wanted.title }) }, t);
      costCents = written.amountCents;
      // Aunque el importe sea el mismo, han podido cambiar la fecha o quién paga.
      touched = true;
    } else if (costCents !== null && wanted.title !== row.title) {
      await updateCost(inTx, ref, { description: wanted.title }, t);
    }
    if (costCents !== row.costCents) touched = true;

    if (touched) {
      await tx.updateTable("maintenance_intervention").set({ costCents, updatedAt: ctx.now }).where("id", "=", row.id).execute();
      // Sin notas ni contactos: solo lo que se puede leer en una línea de la actividad.
      const shown = changedKeys.filter((key) => key === "title" || key === "performedOn" || key === "kind" || key === "performedByMemberId");
      const changes = Object.fromEntries(shown.map((key) => [key, { from: row[key], to: wanted[key] }]));
      await emit(ctx, "maintenance.intervention.updated", { interventionId: row.id }, { tx, ref, summaryParams: { title: wanted.title }, ...(shown.length > 0 ? { changes } : {}) });
    }
    return withWarning(await interventionDetail(inTx, row.id, t), written);
  });
}

/** Borra un trabajo y su coste; su gasto, salvo que se pida conservarlo o ya no se pueda borrar (RF-MAN-41 d). La tarea de la que viene no cambia. */
export async function removeIntervention(ctx: HouseholdContext, input: { interventionId: string; deleteExpense?: boolean | undefined }, _t: Translate): Promise<Out["interventions"]["remove"]> {
  requirePermission(ctx, "maintenance.intervention.delete");
  await ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const row = await lockIntervention(tx, input.interventionId);
    const ref = interventionRef(row.id);
    await removeCost(inTx, ref, input.deleteExpense === undefined ? {} : { deleteExpense: input.deleteExpense });
    // Sin enlaces, los ficheros los recoge la purga.
    for (const attachment of await listFor(inTx, ref)) await unlink(inTx, attachment.id, ref);
    await tx.deleteFrom("maintenance_intervention").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, ref, { tx });
    await emit(ctx, "maintenance.intervention.deleted", { interventionId: row.id }, { tx, ref, summaryParams: { title: row.title } });
  });
  return { id: input.interventionId, deleted: true };
}
