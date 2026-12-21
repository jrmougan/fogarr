import type { Selectable } from "kysely";
import type { PageQuery } from "@fogarr/core/contract";
import { entityRefKey, type EntityRef } from "@fogarr/core/kernel";
import { ISSUE_APPOINTMENT_REMINDER, isUnresolvedIssue, UNRESOLVED_ISSUE_STATUSES } from "@fogarr/module-maintenance/domain/issues";
import type { IssueSummary, MaintenanceIssueSeverity } from "@fogarr/module-maintenance/domain/types";
import { listForMany } from "@/core/attachments";
import type { DB, TenantDb } from "@/core/db";
import type { EntityResolver, HouseholdContext } from "@/core/kernel";
import { cancelByKeyFrom, pendingOfType, upsertFrom } from "@/core/reminders";
import { contactRefs, holdContacts, type MaintenanceSource } from "./common";
import { notFound } from "./errors";

// Filas de `maintenance_issue` (RF-MAN-33 a RF-MAN-38) y el recordatorio de su cita.
//
// ORDEN DE BLOQUEO: contacto → elemento → vivienda → incidencia (por `id`) → intervención → hogar y
// costes → series de recordatorios. `syncAppointments` toma las series: va siempre lo último.

export type IssueRow = Omit<Selectable<DB["maintenance_issue"]>, "householdId">;

export const ISSUE_COLUMNS = [
  "id",
  "propertyId",
  "assetId",
  "roomId",
  "title",
  "description",
  "severity",
  "status",
  "waitingFor",
  "reportedByMemberId",
  "assignedToMemberId",
  "contactId",
  "appointmentAt",
  "isUnderWarranty",
  "estimatedCostCents",
  "resolvedOn",
  "resolution",
  "createdAt",
  "updatedAt",
] as const;
export const issueQuery = (db: TenantDb) => db.selectFrom("maintenance_issue").select(ISSUE_COLUMNS);

export const issueRef = (issueId: string): EntityRef => ({ moduleId: "maintenance", entityType: "issue", entityId: issueId });

/** Incidencias: su título y, de subtítulo, el elemento o la vivienda. Sin permiso, ninguna. */
export const resolveIssues: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.issue.read")) return [];
  const rows = await ctx.db
    .selectFrom("maintenance_issue")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_issue.propertyId")
    .leftJoin("maintenance_asset", "maintenance_asset.id", "maintenance_issue.assetId")
    .select(["maintenance_issue.id", "maintenance_issue.title", "maintenance_property.name as propertyName", "maintenance_asset.name as assetName"])
    .where("maintenance_issue.id", "in", ids)
    .execute();
  return rows.map((row) => ({ id: row.id, title: row.title, subtitle: row.assetName ?? row.propertyName }));
};

/** Las pendientes de `memberId`, bloqueadas en orden, con sus contactos y sus viviendas sujetos antes. */
export async function lockIssuesOfMember(tx: TenantDb, memberId: string): Promise<string[]> {
  return lockOpen(tx, () => tx.selectFrom("maintenance_issue").select(["id", "propertyId", "contactId"]).where("assignedToMemberId", "=", memberId).where("status", "in", [...UNRESOLVED_ISSUE_STATUSES]).orderBy("id"));
}

interface LockableQuery {
  execute(): Promise<Array<{ id: string; propertyId: string; contactId: string | null }>>;
  forUpdate(): LockableQuery;
}
async function lockOpen(tx: TenantDb, query: () => LockableQuery): Promise<string[]> {
  const seen = await query().execute();
  if (seen.length === 0) return [];
  await holdContacts(tx);
  await tx.selectFrom("maintenance_property").select("id").where("id", "in", [...new Set(seen.map((row) => row.propertyId))]).orderBy("id").forKeyShare().execute();
  return (await query().forUpdate().execute()).map((row) => row.id);
}

/**
 * La incidencia bloqueada, o 404. Antes, su contacto, su elemento y su vivienda con `FOR KEY SHARE`:
 * pedirlos después se cruzaría con quien borra ese contacto (que vacía el enlace en esta fila),
 * mueve el elemento o archiva la vivienda.
 */
export async function lockIssue(tx: TenantDb, issueId: string): Promise<IssueRow> {
  const facts = await tx.selectFrom("maintenance_issue").select(["contactId", "assetId", "propertyId"]).where("id", "=", issueId).executeTakeFirst();
  if (!facts) throw notFound("Incidencia");
  if (facts.contactId !== null) await tx.selectFrom("core_contact").select("id").where("id", "=", facts.contactId).forKeyShare().execute();
  if (facts.assetId !== null) await tx.selectFrom("maintenance_asset").select("id").where("id", "=", facts.assetId).forKeyShare().execute();
  await tx.selectFrom("maintenance_property").select("id").where("id", "=", facts.propertyId).forKeyShare().execute();
  const row = await issueQuery(tx).where("id", "=", issueId).forUpdate().executeTakeFirst();
  if (!row) throw notFound("Incidencia");
  return row;
}

/** Filas a `IssueSummary`, con los nombres, los contactos y los recuentos de todas en una consulta de cada. */
export async function toIssueSummaries(ctx: HouseholdContext, rows: readonly IssueRow[]): Promise<IssueSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [places, comments, contact, attachments] = await Promise.all([
    ctx.db
      .selectFrom("maintenance_issue")
      .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_issue.propertyId")
      .leftJoin("maintenance_asset", "maintenance_asset.id", "maintenance_issue.assetId")
      .leftJoin("maintenance_room", "maintenance_room.id", "maintenance_issue.roomId")
      .select(["maintenance_issue.id", "maintenance_property.name as propertyName", "maintenance_asset.name as assetName", "maintenance_room.name as roomName"])
      .where("maintenance_issue.id", "in", ids)
      .execute(),
    ctx.db
      .selectFrom("maintenance_issue_comment")
      .select((eb) => ["issueId", eb.cast<number>(eb.fn.countAll(), "int4").as("count")])
      .where("issueId", "in", ids)
      .groupBy("issueId")
      .execute(),
    contactRefs(ctx, rows.map((row) => row.contactId)),
    listForMany(ctx, ids.map(issueRef)),
  ]);
  const placeOf = new Map(places.map((place) => [place.id, place]));
  const commentsOf = new Map(comments.map((row) => [row.issueId, row.count]));
  return rows.map((row) => ({
    id: row.id,
    propertyId: row.propertyId,
    propertyName: placeOf.get(row.id)?.propertyName ?? "",
    assetId: row.assetId,
    assetName: placeOf.get(row.id)?.assetName ?? null,
    roomId: row.roomId,
    roomName: placeOf.get(row.id)?.roomName ?? null,
    title: row.title,
    severity: row.severity,
    status: row.status,
    waitingFor: row.waitingFor,
    reportedByMemberId: row.reportedByMemberId,
    assignedToMemberId: row.assignedToMemberId,
    contactId: row.contactId,
    contact: contact(row.contactId),
    appointmentAt: row.appointmentAt?.toISOString() ?? null,
    resolvedOn: row.resolvedOn,
    commentCount: commentsOf.get(row.id) ?? 0,
    attachmentCount: new Set((attachments.get(entityRefKey(issueRef(row.id))) ?? []).map((item) => item.id)).size,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** Incidencias por id, en ese orden, para un historial. Sin `maintenance.issue.read`, ninguna. */
export async function issuesById(ctx: HouseholdContext, ids: readonly string[]): Promise<IssueSummary[]> {
  if (ids.length === 0 || !ctx.can("maintenance.issue.read")) return [];
  const found = new Map((await toIssueSummaries(ctx, await issueQuery(ctx.db).where("id", "in", [...ids]).execute())).map((issue) => [issue.id, issue]));
  return ids.flatMap((id) => found.get(id) ?? []);
}

/** Bloque «Incidencias abiertas» del inicio: las más graves primero; `null` sin permiso. */
export async function openIssuesBlock(
  ctx: HouseholdContext,
  filter: { propertyId?: string; limit: number },
): Promise<{ items: IssueSummary[]; total: number; bySeverity: Array<{ severity: MaintenanceIssueSeverity; count: number }> } | null> {
  if (!ctx.can("maintenance.issue.read")) return null;
  // Como las tareas del inicio: lo de una vivienda archivada no sale ni pidiéndola.
  let open = ctx.db
    .selectFrom("maintenance_issue")
    .where("status", "in", [...UNRESOLVED_ISSUE_STATUSES])
    .where("propertyId", "in", (eb) => eb.selectFrom("maintenance_property").select("id").where("archivedAt", "is", null));
  if (filter.propertyId !== undefined) open = open.where("propertyId", "=", filter.propertyId);
  const [bySeverity, rows] = await Promise.all([
    open
      .select((eb) => ["severity", eb.cast<number>(eb.fn.countAll(), "int4").as("count")])
      .groupBy("severity")
      .orderBy("severity", "desc")
      .execute(),
    open.select(ISSUE_COLUMNS).orderBy("severity", "desc").orderBy("createdAt").orderBy("id").limit(filter.limit).execute(),
  ]);
  return { items: await toIssueSummaries(ctx, rows), total: bySeverity.reduce((sum, row) => sum + row.count, 0), bySeverity };
}

/** Historial mezclado de trabajos e incidencias (de un elemento o de un contacto), de lo último a lo más antiguo. */
export type HistoryScope = { assetId: string } | { contactId: string };
export type HistoryQuery = PageQuery & HistoryScope;

/**
 * Con todas, las filas se bloquean: nadie cierra una ni cambia su cita entre leerla y declarar su
 * recordatorio. Con unas pocas ya lo ha hecho quien llama (tiene bloqueada la incidencia o, al
 * archivar, la vivienda, que `lockIssue` sujeta).
 */
const lockAppointments = (tx: TenantDb): Promise<string[]> =>
  lockOpen(tx, () => tx.selectFrom("maintenance_issue").select(["id", "propertyId", "contactId"]).where("appointmentAt", "is not", null).where("status", "in", [...UNRESOLVED_ISSUE_STATUSES]).orderBy("id"));

/**
 * Deja el recordatorio de la cita de esas incidencias (o de todas) como debe estar (RF-MAN-35): uno
 * con hora mientras la incidencia siga abierta, la cita no haya pasado y su vivienda no esté
 * archivada; para el responsable o, sin él, para todos. Idempotente.
 */
export async function syncAppointments(source: MaintenanceSource, issueIds: readonly string[] | "all"): Promise<void> {
  if (issueIds !== "all" && issueIds.length === 0) return;
  await source.db.transaction(async (tx) => {
    const inside = { ...source, db: tx };
    const locked = issueIds === "all" ? await lockAppointments(tx) : issueIds;
    const pending = (await pendingOfType(tx, { moduleId: "maintenance", entityType: "issue" }, issueIds === "all" ? undefined : issueIds)).filter((reminder) => reminder.kind === ISSUE_APPOINTMENT_REMINDER.kind);
    const alive = new Set(pending.flatMap((reminder) => reminder.ref?.entityId ?? []));
    // Con todas, también las que tienen un recordatorio que ya no les toca.
    const ids = [...new Set([...locked, ...alive])].sort();
    if (ids.length === 0) return;
    const rows = await tx
      .selectFrom("maintenance_issue")
      .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_issue.propertyId")
      .leftJoin("core_contact", "core_contact.id", "maintenance_issue.contactId")
      .leftJoin("core_member", "core_member.id", "maintenance_issue.assignedToMemberId")
      .select([
        "maintenance_issue.id",
        "maintenance_issue.title",
        "maintenance_issue.status",
        "maintenance_issue.appointmentAt",
        "maintenance_property.archivedAt",
        "core_contact.name as contactName",
        "core_member.id as assigneeId",
        "core_member.status as assigneeStatus",
        "core_member.userId as assigneeUserId",
      ])
      .where("maintenance_issue.id", "in", ids)
      .execute();
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of ids) {
      const row = byId.get(id);
      const dedupeKey = ISSUE_APPOINTMENT_REMINDER.dedupeKey(id);
      if (!row || row.appointmentAt === null || row.appointmentAt <= source.now || !isUnresolvedIssue(row.status) || row.archivedAt !== null) {
        if (alive.has(id)) await cancelByKeyFrom(inside, dedupeKey);
        continue;
      }
      await upsertFrom(inside, {
        ref: issueRef(id),
        kind: ISSUE_APPOINTMENT_REMINDER.kind,
        dedupeKey,
        ...(row.contactName === null
          ? { titleKey: "maintenance.reminder.appointment", titleParams: { issue: row.title } }
          : { titleKey: "maintenance.reminder.appointmentWith", titleParams: { contact: row.contactName, issue: row.title } }),
        dueAt: row.appointmentAt,
        leadTimes: ISSUE_APPOINTMENT_REMINDER.leadTimes,
        // Quien ya ha salido del hogar o no tiene cuenta no se enteraría: el aviso es para todos.
        assigneeMemberIds: row.assigneeId !== null && row.assigneeStatus === "ACTIVE" && row.assigneeUserId !== null ? [row.assigneeId] : [],
      });
    }
  });
}

/**
 * Pasa a otra vivienda las incidencias de un elemento que se mueve; pierden su estancia. Devuelve
 * cuáles: quien llama sincroniza después sus citas (`syncAppointments`), cuando ya no le quede nada
 * por bloquear antes que las series.
 */
export async function moveIssuesOfAsset(ctx: HouseholdContext, tx: HouseholdContext["db"], assetId: string, propertyId: string): Promise<string[]> {
  const rows = await tx.selectFrom("maintenance_issue").select("id").where("assetId", "=", assetId).orderBy("id").forUpdate().execute();
  const ids = rows.map((row) => row.id);
  if (ids.length > 0) await tx.updateTable("maintenance_issue").set({ propertyId, roomId: null, updatedAt: ctx.now }).where("id", "in", ids).execute();
  return ids;
}
