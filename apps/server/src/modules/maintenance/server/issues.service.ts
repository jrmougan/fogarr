import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import type { PageQuery } from "@fogarr/core/contract";
import { ConflictError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { canTransitionIssue, isUnresolvedIssue, nextIssueStatuses, UNRESOLVED_ISSUE_STATUSES } from "@fogarr/module-maintenance/domain/issues";
import type { Issue, IssueComment, IssueListInput, IssueSummary, MaintenanceIssueStatus } from "@fogarr/module-maintenance/domain/types";
import { assertContact } from "@/core/contacts";
import { keysetPage, toPage, type KeysetOrder, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit, type ActivityChanges } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { releaseAttachments, setAttachments } from "./attachment-links";
import { canReadCosts, sourceOf, todayOf } from "./common";
import { invalid, invalidIssueTransition, isUniqueViolation, notFound } from "./errors";
import { interventionDetail, interventionsOfIssue, performedDay, recordInterventionWithCost } from "./intervention-records";
import { withWarning } from "./interventions.service";
import { forgetIssueNotices, notifyIssueCommented, notifyIssueResolved, notifyIssueWritten } from "./issue-notices";
import { ISSUE_COLUMNS, issueQuery, issueRef, lockIssue, syncAppointments, toIssueSummaries, type IssueRow } from "./issue-records";
import { assertRoom, usableAsset, usableProperty } from "./property-refs";
import { assertActiveMembers } from "./task-records";

// Incidencias (RF-MAN-33 a RF-MAN-38). Quien no tiene `maintenance.issue.update` gestiona solo las
// que abrió, mientras no estén cerradas, y sin repartir trabajo: ni responsable, ni profesional, ni
// cita, ni importes. Orden de bloqueo, en `issue-records.ts`.

type In = InferContractRouterInputs<typeof maintenanceContract>["issues"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["issues"];

const UPDATE = "maintenance.issue.update";
const UPDATE_OWN = "maintenance.issue.updateOwn";

/** La abrió este miembro y sigue pendiente. */
const isOwnOpen = (ctx: HouseholdContext, row: IssueRow) => row.reportedByMemberId === ctx.member.id && isUnresolvedIssue(row.status);

const canUpdate = (ctx: HouseholdContext, row: IssueRow): boolean => ctx.can(UPDATE) || (ctx.can(UPDATE_OWN) && isOwnOpen(ctx, row));

/** Lo mismo que comprueban `changeIssueStatus` y `resolveIssue`. */
function allowedStatuses(ctx: HouseholdContext, row: IssueRow): MaintenanceIssueStatus[] {
  if (ctx.can(UPDATE)) return [...nextIssueStatuses(row.status)];
  return ctx.can(UPDATE_OWN) && isOwnOpen(ctx, row) ? ["DISCARDED"] : [];
}

// ---------------------------------------------------------------------------------------
// Lecturas

async function detailOf(ctx: HouseholdContext, issueId: string): Promise<Issue> {
  const row = await issueQuery(ctx.db).where("id", "=", issueId).executeTakeFirst();
  if (!row) throw notFound("Incidencia");
  const [summary] = await toIssueSummaries(ctx, [row]);
  const comments = await ctx.db.selectFrom("maintenance_issue_comment").select(["id", "issueId", "authorMemberId", "body", "createdAt"]).where("issueId", "=", row.id).orderBy("createdAt").orderBy("id").execute();
  return {
    ...(summary as IssueSummary),
    description: row.description,
    isUnderWarranty: row.isUnderWarranty,
    estimatedCostCents: canReadCosts(ctx) ? row.estimatedCostCents : null,
    currency: ctx.household.currency,
    resolution: row.resolution,
    comments: comments.map((comment) => ({ ...comment, createdAt: comment.createdAt.toISOString() })),
    interventions: await interventionsOfIssue(ctx, row.id),
    canUpdate: canUpdate(ctx, row),
    allowedStatuses: allowedStatuses(ctx, row),
  };
}

type Order = readonly KeysetOrder<"severity" | "createdAt" | "resolvedOn" | "updatedAt" | "id">[];
/** Lo más grave primero (el enumerado va de `LOW` a `URGENT`) y, a igual gravedad, lo que lleva más tiempo. */
const BY_SEVERITY: Order = [{ column: "severity", direction: "desc" }, { column: "createdAt", direction: "asc" }, { column: "id", direction: "asc" }];
const latestBy = (column: "resolvedOn" | "createdAt"): Order => [{ column, direction: "desc" }, ...(column === "createdAt" ? [] : [{ column: "createdAt", direction: "desc" } as const]), { column: "id", direction: "desc" }];

/**
 * Las pendientes, por gravedad y antigüedad; las cerradas y «todas», de lo último a lo más antiguo
 * (una descartada no guarda cuándo se cerró: por su alta). Las de una vivienda archivada solo salen
 * si se pide esa vivienda.
 */
export async function listIssues(ctx: HouseholdContext, input: PageQuery & IssueListInput, _t: Translate): Promise<Out["list"]> {
  requirePermission(ctx, "maintenance.issue.read");
  const { propertyId, assetId, contactId, severity, assignedToMemberId, status = "UNRESOLVED" } = input;
  let query = ctx.db.selectFrom("maintenance_issue").select(ISSUE_COLUMNS);
  if (status === "UNRESOLVED") query = query.where("status", "in", [...UNRESOLVED_ISSUE_STATUSES]);
  else if (status !== "ALL") query = query.where("status", "=", status);
  if (propertyId !== undefined) query = query.where("propertyId", "=", propertyId);
  else query = query.where("propertyId", "in", (eb) => eb.selectFrom("maintenance_property").select("id").where("archivedAt", "is", null));
  if (assetId !== undefined) query = query.where("assetId", "=", assetId);
  if (contactId !== undefined) query = query.where("contactId", "=", contactId);
  if (severity !== undefined) query = query.where("severity", "=", severity);
  if (assignedToMemberId !== undefined) query = query.where("assignedToMemberId", "=", assignedToMemberId);
  const orderBy = status === "RESOLVED" ? latestBy("resolvedOn") : status === "DISCARDED" || status === "ALL" ? latestBy("createdAt") : BY_SEVERITY;
  const page = toPage(await keysetPage(query, { table: "maintenance_issue", orderBy, query: input }).execute(), input, (row) => row);
  return { items: await toIssueSummaries(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getIssue(ctx: HouseholdContext, input: In["get"], _t: Translate): Promise<Out["get"]> {
  requirePermission(ctx, "maintenance.issue.read");
  return detailOf(ctx, input.issueId);
}

// ---------------------------------------------------------------------------------------
// Abrir y editar

type Organized = { assignedToMemberId: string | null; contactId: string | null; appointmentAt: Date | null };
const NOBODY: Organized = { assignedToMemberId: null, contactId: null, appointmentAt: null };

const instant = (value: string | null) => (value === null ? null : new Date(value));

/** Lo que solo decide quien gestiona incidencias, y solo si cambia. Ocuparse uno mismo no es asignar a otro. */
function requireOrganizer(ctx: HouseholdContext, input: { assignedToMemberId?: string | null | undefined; contactId?: string | null | undefined; appointmentAt?: string | null | undefined; estimatedCostCents?: number | null | undefined }, current: Organized): void {
  const { assignedToMemberId: assignee, contactId, appointmentAt } = input;
  const assignsOthers = assignee !== undefined && assignee !== current.assignedToMemberId && ![assignee, current.assignedToMemberId].every((id) => id === null || id === ctx.member.id);
  const newContact = contactId !== undefined && contactId !== current.contactId;
  const newAppointment = appointmentAt !== undefined && instant(appointmentAt)?.getTime() !== current.appointmentAt?.getTime();
  if (assignsOthers || newContact || newAppointment || input.estimatedCostCents !== undefined) requirePermission(ctx, UPDATE);
  if (input.estimatedCostCents !== undefined) requirePermission(ctx, "maintenance.intervention.readCosts");
}

/** La ya creada con ese `id`, para un reintento; la de otra persona o con otro título, 409. */
async function alreadyCreated(ctx: HouseholdContext, db: TenantDb, id: string, title: string): Promise<Issue | null> {
  const existing = await issueQuery(db).where("id", "=", id).executeTakeFirst();
  if (!existing) return null;
  if (existing.reportedByMemberId !== ctx.member.id || existing.title !== title) throw new ConflictError("Ese identificador ya está en uso");
  return detailOf({ ...ctx, db }, id);
}

/**
 * Abre una incidencia (RF-MAN-33). Basta el título. Admite el `id` generado en el cliente (o el que
 * MCP deriva de su `idempotencyKey`): repetir el alta devuelve la que ya se creó, sin otro aviso.
 */
export async function createIssue(ctx: HouseholdContext, input: In["create"], _t: Translate): Promise<Out["create"]> {
  requirePermission(ctx, "maintenance.issue.create");
  requireOrganizer(ctx, input, NOBODY);
  const id = input.id ?? createId();
  try {
    return await ctx.db.transaction(async (tx) => {
      const inTx = { ...ctx, db: tx };
      const existing = input.id === undefined ? null : await alreadyCreated(ctx, tx, id, input.title);
      if (existing) return existing;
      if (input.contactId) await assertContact(inTx, input.contactId);
      const asset = input.assetId ? await usableAsset(ctx, tx, input.assetId) : null;
      if (asset && input.propertyId !== undefined && input.propertyId !== asset.propertyId) throw invalid("propertyId", "El elemento está en otra vivienda");
      const property = await usableProperty(ctx, tx, asset?.propertyId ?? input.propertyId);
      if (input.roomId) await assertRoom(tx, input.roomId, property.id);
      if (input.assignedToMemberId) await assertActiveMembers(tx, [input.assignedToMemberId], "assignedToMemberId");
      const row = await tx
        .insertInto("maintenance_issue")
        .values({
          id,
          propertyId: property.id,
          assetId: asset?.id ?? null,
          roomId: input.roomId ?? null,
          title: input.title,
          description: input.description ?? null,
          severity: input.severity ?? "NORMAL",
          reportedByMemberId: ctx.member.id,
          assignedToMemberId: input.assignedToMemberId ?? null,
          contactId: input.contactId ?? null,
          appointmentAt: instant(input.appointmentAt ?? null),
          isUnderWarranty: input.isUnderWarranty ?? false,
          estimatedCostCents: input.estimatedCostCents ?? null,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .returning(ISSUE_COLUMNS)
        .executeTakeFirstOrThrow();
      await setAttachments(ctx, tx, issueRef(id), { photo: input.photoAttachmentIds, document: input.documentAttachmentIds });
      await emit(
        ctx,
        "maintenance.issue.reported",
        { issueId: id, propertyId: row.propertyId, severity: row.severity, ...(row.assetId === null ? {} : { assetId: row.assetId }) },
        { tx, ref: issueRef(id), summaryParams: { title: row.title } },
      );
      await notifyIssueWritten(ctx, tx, row, null);
      if (row.appointmentAt !== null) await syncAppointments(sourceOf(ctx, tx), [id]);
      return detailOf(inTx, id);
    });
  } catch (error) {
    // El mismo `id` a la vez: gana uno y el otro devuelve la suya. Si no es de este hogar, 409.
    if (!isUniqueViolation(error, "maintenance_issue_pkey")) throw error;
    const winner = await alreadyCreated(ctx, ctx.db, id, input.title);
    if (!winner) throw new ConflictError("Ese identificador ya está en uso");
    return winner;
  }
}

/** Vivienda, elemento y estancia que quedan. Solo se comprueba que admiten algo nuevo si cambian. */
async function placeOf(ctx: HouseholdContext, tx: TenantDb, row: IssueRow, input: In["update"]): Promise<Pick<IssueRow, "propertyId" | "assetId" | "roomId">> {
  const assetId = input.assetId === undefined ? row.assetId : input.assetId;
  const asset = assetId === null ? null : await usableAsset(ctx, tx, assetId, { allowRetired: assetId === row.assetId });
  const propertyId = input.propertyId ?? asset?.propertyId ?? row.propertyId;
  if (asset && asset.propertyId !== propertyId) throw invalid(input.assetId === undefined ? "propertyId" : "assetId", "El elemento no es de esa vivienda");
  if (propertyId !== row.propertyId) await usableProperty(ctx, tx, propertyId);
  // La estancia es de la vivienda: al cambiar de vivienda se queda sin ella, salvo que se envíe otra.
  const roomId = input.roomId === undefined ? (propertyId === row.propertyId ? row.roomId : null) : input.roomId;
  if (roomId !== null && roomId !== row.roomId) await assertRoom(tx, roomId, propertyId);
  return { propertyId, assetId, roomId };
}

/** Lo que se enseña en la actividad, con su valor. De la descripción, solo que ha cambiado; de los importes, nada. */
const TRACKED = ["title", "severity", "propertyId", "assetId", "roomId", "assignedToMemberId", "contactId", "isUnderWarranty"] as const;

function changesBetween(before: IssueRow, after: IssueRow): ActivityChanges {
  const changes: ActivityChanges = {};
  for (const field of TRACKED) if (before[field] !== after[field]) changes[field] = { from: before[field], to: after[field] };
  if (before.appointmentAt?.getTime() !== after.appointmentAt?.getTime()) changes["appointmentAt"] = { from: before.appointmentAt?.toISOString() ?? null, to: after.appointmentAt?.toISOString() ?? null };
  if (before.description !== after.description) changes["description"] = { from: null, to: null };
  return changes;
}

const announceUpdate = (ctx: HouseholdContext, tx: TenantDb, row: IssueRow, changes: ActivityChanges) =>
  emit(ctx, "maintenance.issue.updated", { issueId: row.id, status: row.status }, { tx, ref: issueRef(row.id), summaryParams: { title: row.title }, ...(Object.keys(changes).length > 0 ? { changes } : {}) });

/** Cambia lo enviado. Una cerrada solo la corrige quien gestiona incidencias. */
export async function updateIssue(ctx: HouseholdContext, input: In["update"], _t: Translate): Promise<Out["update"]> {
  requirePermission(ctx, UPDATE_OWN);
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    // Lo nuevo se sujeta antes que la incidencia (orden de bloqueo), pero tras el 404 y el 403 de
    // ella: a quien no puede editarla no se le dice nada de un contacto ni de un elemento.
    const seen = await issueQuery(tx).where("id", "=", input.issueId).executeTakeFirst();
    if (!seen) throw notFound("Incidencia");
    if (!isOwnOpen(ctx, seen)) requirePermission(ctx, UPDATE);
    requireOrganizer(ctx, input, seen);
    if (input.contactId && input.contactId !== seen.contactId) await assertContact(inTx, input.contactId);
    if (input.assetId) await usableAsset(ctx, tx, input.assetId, { allowRetired: true });
    const row = await lockIssue(tx, input.issueId);
    // Otra vez, ya bloqueada: entretanto han podido cerrarla.
    if (!isOwnOpen(ctx, row)) requirePermission(ctx, UPDATE);
    requireOrganizer(ctx, input, row);

    const place = await placeOf(ctx, tx, row, input);
    const assignedToMemberId = input.assignedToMemberId === undefined ? row.assignedToMemberId : input.assignedToMemberId;
    if (assignedToMemberId !== null && assignedToMemberId !== row.assignedToMemberId) await assertActiveMembers(tx, [assignedToMemberId], "assignedToMemberId");
    const updated: IssueRow = {
      ...row,
      ...place,
      title: input.title ?? row.title,
      description: input.description === undefined ? row.description : input.description,
      severity: input.severity ?? row.severity,
      assignedToMemberId,
      contactId: input.contactId === undefined ? row.contactId : input.contactId,
      appointmentAt: input.appointmentAt === undefined ? row.appointmentAt : instant(input.appointmentAt),
      isUnderWarranty: input.isUnderWarranty ?? row.isUnderWarranty,
      estimatedCostCents: input.estimatedCostCents === undefined ? row.estimatedCostCents : input.estimatedCostCents,
    };
    const changes = changesBetween(row, updated);
    const files = await setAttachments(ctx, tx, issueRef(row.id), { photo: input.photoAttachmentIds, document: input.documentAttachmentIds });
    if (!files && Object.keys(changes).length === 0 && updated.estimatedCostCents === row.estimatedCostCents) return detailOf(inTx, row.id);

    const { id, createdAt: _createdAt, ...columns } = updated;
    await tx.updateTable("maintenance_issue").set({ ...columns, updatedAt: ctx.now }).where("id", "=", id).execute();
    await announceUpdate(ctx, tx, updated, changes);
    await notifyIssueWritten(ctx, tx, updated, row);
    if (row.appointmentAt !== null || updated.appointmentAt !== null) await syncAppointments(sourceOf(ctx, tx), [id]);
    return detailOf(inTx, id);
  });
}

// ---------------------------------------------------------------------------------------
// Estados

/**
 * Cambia el estado o la reabre (RF-MAN-34). Reabrir conserva la solución anterior y repone la cita si
 * aún no ha llegado. Sin `maintenance.issue.update`, solo descartar una propia: lo demás, 403.
 */
export async function changeIssueStatus(ctx: HouseholdContext, input: In["setStatus"], _t: Translate): Promise<Out["setStatus"]> {
  requirePermission(ctx, UPDATE_OWN);
  const { status } = input;
  return ctx.db.transaction(async (tx) => {
    const row = await lockIssue(tx, input.issueId);
    if (status !== "DISCARDED" || row.reportedByMemberId !== ctx.member.id) requirePermission(ctx, UPDATE);
    if (!canTransitionIssue(row.status, status)) throw invalidIssueTransition();
    // Al reabrirla, quien se ocupaba ha podido irse del hogar.
    const assignee = row.assignedToMemberId === null ? undefined : await tx.selectFrom("core_member").select("id").where("id", "=", row.assignedToMemberId).where("status", "=", "ACTIVE").executeTakeFirst();
    await tx
      .updateTable("maintenance_issue")
      .set({ status, waitingFor: status === "WAITING" ? (input.waitingFor ?? null) : null, resolvedOn: null, assignedToMemberId: assignee?.id ?? null, updatedAt: ctx.now })
      .where("id", "=", row.id)
      .execute();
    // Descartada, sobra lo que se avisó; reabierta, que estaba resuelta.
    if (status === "DISCARDED" || !isUnresolvedIssue(row.status)) await forgetIssueNotices(tx, row.id);
    if (isUnresolvedIssue(row.status)) await announceUpdate(ctx, tx, { ...row, status }, { status: { from: row.status, to: status } });
    else await emit(ctx, "maintenance.issue.reopened", { issueId: row.id }, { tx, ref: issueRef(row.id), summaryParams: { title: row.title } });
    if (row.appointmentAt !== null) await syncAppointments(sourceOf(ctx, tx), [row.id]);
    return detailOf({ ...ctx, db: tx }, row.id);
  });
}

/**
 * Resuelve una incidencia y, si se indica, registra el trabajo que la resolvió con su coste, todo en
 * una transacción (RF-MAN-36). Con la fila bloqueada: de dos a la vez, la segunda la encuentra ya
 * resuelta y recibe 409 sin dejar otro trabajo ni otro gasto.
 */
export async function resolveIssue(ctx: HouseholdContext, input: In["resolve"], t: Translate): Promise<Out["resolve"]> {
  requirePermission(ctx, UPDATE);
  const work = input.intervention;
  if (work) requirePermission(ctx, "maintenance.intervention.create");
  if (work?.cost) requirePermission(ctx, "maintenance.intervention.readCosts");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    if (work?.contactId) await assertContact(inTx, work.contactId);
    const row = await lockIssue(tx, input.issueId);
    if (!canTransitionIssue(row.status, "RESOLVED")) throw invalidIssueTransition();
    // En una vivienda archivada se puede cerrar lo que quedara, pero no apuntar trabajos.
    if (work) await usableProperty(ctx, tx, row.propertyId);
    const resolvedOn = performedDay(ctx, input.resolvedOn ?? todayOf(ctx), "resolvedOn");
    await tx
      .updateTable("maintenance_issue")
      .set({ status: "RESOLVED", resolvedOn, waitingFor: null, ...(input.resolution === undefined ? {} : { resolution: input.resolution }), updatedAt: ctx.now })
      .where("id", "=", row.id)
      .execute();

    let recorded: Awaited<ReturnType<typeof recordInterventionWithCost>> | null = null;
    if (work) {
      const contactId = work.contactId === undefined ? row.contactId : work.contactId;
      recorded = await recordInterventionWithCost(
        ctx,
        tx,
        {
          kind: work.kind ?? "REPAIR",
          title: work.title ?? row.title,
          propertyId: row.propertyId,
          assetId: row.assetId,
          issueId: row.id,
          performedOn: work.performedOn ?? resolvedOn,
          performedByMemberId: work.performedByMemberId === undefined ? (contactId === null ? ctx.member.id : null) : work.performedByMemberId,
          contactId,
          notes: work.notes ?? null,
          durationMinutes: work.durationMinutes ?? null,
          ...(work.invoiceAttachmentIds ? { invoiceAttachmentIds: work.invoiceAttachmentIds } : {}),
          ...(work.photoAttachmentIds ? { photoAttachmentIds: work.photoAttachmentIds } : {}),
          ...(work.cost ? { cost: work.cost } : {}),
        },
        t,
      );
    }
    await emit(ctx, "maintenance.issue.resolved", { issueId: row.id, resolvedOn, ...(recorded ? { interventionId: recorded.id } : {}) }, { tx, ref: issueRef(row.id), summaryParams: { title: row.title } });
    await forgetIssueNotices(tx, row.id);
    await notifyIssueResolved(ctx, tx, row);
    if (row.appointmentAt !== null) await syncAppointments(sourceOf(ctx, tx), [row.id]);
    return { issue: await detailOf(inTx, row.id), intervention: recorded ? withWarning(await interventionDetail(inTx, recorded.id, t), recorded.cost) : null };
  });
}

// ---------------------------------------------------------------------------------------
// Comentarios y borrado

/** Comenta cualquiera que pueda abrir incidencias, también en una cerrada. */
export async function addIssueComment(ctx: HouseholdContext, input: In["addComment"], _t: Translate): Promise<Out["addComment"]> {
  requirePermission(ctx, "maintenance.issue.create");
  return ctx.db.transaction(async (tx) => {
    const row = await issueQuery(tx).where("id", "=", input.issueId).forKeyShare().executeTakeFirst();
    if (!row) throw notFound("Incidencia");
    const comment: IssueComment = { id: createId(), issueId: row.id, authorMemberId: ctx.member.id, body: input.body, createdAt: ctx.now.toISOString() };
    await tx.insertInto("maintenance_issue_comment").values({ ...comment, createdAt: ctx.now, updatedAt: ctx.now }).execute();
    await emit(ctx, "maintenance.issue.commented", { issueId: row.id, commentId: comment.id }, { tx, ref: issueRef(row.id) });
    await notifyIssueCommented(ctx, tx, row, comment);
    return comment;
  });
}

/** Borra la incidencia con sus comentarios y suelta sus adjuntos y recordatorios; sus trabajos se quedan en el historial. */
export async function removeIssue(ctx: HouseholdContext, input: In["remove"], _t: Translate): Promise<Out["remove"]> {
  requirePermission(ctx, "maintenance.issue.delete");
  await ctx.db.transaction(async (tx) => {
    const row = await lockIssue(tx, input.issueId);
    await releaseAttachments(ctx, tx, [issueRef(row.id)]);
    await forgetIssueNotices(tx, row.id);
    await tx.deleteFrom("maintenance_issue").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, issueRef(row.id), { tx });
    await cancelForFrom(sourceOf(ctx, tx), issueRef(row.id));
    await emit(ctx, "maintenance.issue.deleted", { issueId: row.id }, { tx, ref: issueRef(row.id), summaryParams: { title: row.title } });
  });
  return { id: input.issueId, deleted: true };
}
