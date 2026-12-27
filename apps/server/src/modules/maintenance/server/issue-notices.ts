import { truncate } from "@fogarr/core/lib/text";
import { isUnresolvedIssue } from "@fogarr/module-maintenance/domain/issues";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { cancelPendingDelivery, notify } from "@/core/notifications";
import { issueRef, type IssueRow } from "./issue-records";

// Avisos de las incidencias (apartado 8.4), en la transacción de quien escribe. Nadie recibe el de
// lo que ha hecho uno mismo.

type Notice = "issueUrgent" | "issueAssigned" | "issueResolved" | "issueCommented";

const send = (ctx: HouseholdContext, tx: TenantDb, row: IssueRow, type: string, notice: Notice, recipients: readonly string[] | "all", key: string, params: Record<string, string | { member: string }> = {}) =>
  notify(
    ctx,
    {
      type: `maintenance.issue.${type}`,
      recipients: recipients === "all" ? "all" : recipients.filter((id) => id !== ctx.member.id),
      titleKey: `maintenance.notification.${notice}.title`,
      bodyKey: `maintenance.notification.${notice}.body`,
      params: { title: row.title, ...params },
      ref: issueRef(row.id),
      dedupeKey: `maintenance:issue:${row.id}:${key}`,
    },
    { tx },
  );

/**
 * Los de abrir o editar: a todos si pasa a ser urgente y a quien pasa a ser responsable. Bajarla y
 * volver a subirla, o quitarla y volver a asignarla, es otro aviso. De una ya cerrada no hay ninguno.
 */
export async function notifyIssueWritten(ctx: HouseholdContext, tx: TenantDb, row: IssueRow, before: Pick<IssueRow, "severity" | "assignedToMemberId"> | null): Promise<void> {
  if (!isUnresolvedIssue(row.status)) return;
  if (row.severity === "URGENT" && before?.severity !== "URGENT") {
    const property = await tx.selectFrom("maintenance_property").select("name").where("id", "=", row.propertyId).executeTakeFirstOrThrow();
    await send(ctx, tx, row, "urgentReported", "issueUrgent", "all", `urgent:${ctx.now.toISOString()}`, { member: { member: ctx.member.id }, property: property.name });
  }
  if (row.assignedToMemberId !== null && row.assignedToMemberId !== before?.assignedToMemberId) {
    await send(ctx, tx, row, "assigned", "issueAssigned", [row.assignedToMemberId], `assigned:${ctx.now.toISOString()}`);
  }
}

/** Cerrada o borrada: lo que se avisó de ella y aún no ha salido por correo ya no hace falta. */
export const forgetIssueNotices = (tx: TenantDb, issueId: string): Promise<void> =>
  cancelPendingDelivery(tx, { types: ["maintenance.issue.urgentReported", "maintenance.issue.assigned", "maintenance.issue.commented", "maintenance.issue.resolved"], ref: issueRef(issueId) });

/** A quien la abrió. Reabrirla y volver a resolverla es otro aviso. */
export const notifyIssueResolved = (ctx: HouseholdContext, tx: TenantDb, row: IssueRow): Promise<void> =>
  send(ctx, tx, row, "resolved", "issueResolved", row.reportedByMemberId === null ? [] : [row.reportedByMemberId], `resolved:${ctx.now.toISOString()}`);

/** A quien la abrió y al responsable, con el principio del comentario. */
export const notifyIssueCommented = (ctx: HouseholdContext, tx: TenantDb, row: IssueRow, comment: { id: string; body: string }): Promise<void> =>
  send(ctx, tx, row, "commented", "issueCommented", [row.reportedByMemberId, row.assignedToMemberId].filter((id): id is string => id !== null), `comment:${comment.id}`, {
    member: { member: ctx.member.id },
    comment: truncate(comment.body.replace(/\s+/g, " "), 80),
  });
