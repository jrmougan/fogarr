import { UNRESOLVED_ISSUE_STATUSES } from "@fogarr/module-maintenance/domain/issues";
import type { EventHandler } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { lockIssuesOfMember, syncAppointments } from "./issue-records";
import { holdContacts, type MaintenanceSource } from "./common";
import { fixedAssignees, lockTasks, taskRef } from "./task-records";
import { syncRows } from "./task-reminders";

/**
 * Deja sin responsable las incidencias sin cerrar de quien se va, y su cita, para todos. Las cerradas
 * conservan quién se ocupó. En su propia transacción: la de las tareas toma ya las series de
 * recordatorios, que van detrás de las incidencias.
 */
async function leaveIssues({ db, householdId, now }: MaintenanceSource, memberId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const ids = await lockIssuesOfMember(tx, memberId);
    if (ids.length === 0) return;
    await tx.updateTable("maintenance_issue").set({ assignedToMemberId: null, updatedAt: now }).where("id", "in", ids).execute();
    await syncAppointments({ householdId, db: tx, actor: { kind: "system", memberId: null }, now }, ids);
  });
}

/**
 * `core.member.left` (RF-MAN-31): quien se va deja de estar asignado a sus incidencias sin cerrar
 * (`leaveIssues`) y a sus tareas fijas; de los turnos lo saca el núcleo. La tarea que se queda sin
 * nadie pasa a «cualquiera» y se avisa a `OWNER` y `ADMIN`. Repetir la entrega no encuentra nada que quitar.
 */
export const onMemberLeft: EventHandler = async ({ payload, householdId, db, actor, now }) => {
  const { memberId } = payload as { memberId: string };
  // Quien ha vuelto antes de que se procesara su baja: lo que tiene asignado es suyo (RF-NUC-40).
  const back = await db.selectFrom("core_member").select("id").where("id", "=", memberId).where("status", "=", "ACTIVE").executeTakeFirst();
  if (!back) await releaseMember({ householdId, db, actor, now }, memberId);
};

/**
 * Lo mismo para quien salió con el módulo desactivado: el bus no entrega esas bajas ni las repite.
 * Lo llama la conciliación diaria.
 */
export async function releaseDeparted(source: MaintenanceSource): Promise<void> {
  const departed = await source.db
    .selectFrom("core_member")
    .select("id")
    .where("status", "<>", "ACTIVE")
    .where((eb) =>
      eb.or([
        eb("id", "in", eb.selectFrom("maintenance_task_assignee").select("memberId")),
        eb("id", "in", eb.selectFrom("maintenance_issue").select("assignedToMemberId").where("assignedToMemberId", "is not", null).where("status", "in", [...UNRESOLVED_ISSUE_STATUSES]).$castTo<{ assignedToMemberId: string }>()),
      ]),
    )
    .orderBy("id")
    .execute();
  for (const { id } of departed) await releaseMember(source, id);
}

async function releaseMember(source: MaintenanceSource, memberId: string): Promise<void> {
  const { householdId, now, actor } = source;
  await leaveIssues(source, memberId);
  await source.db.transaction(async (tx) => {
    await holdContacts(tx);
    const assigned = await tx.selectFrom("maintenance_task_assignee").select("taskId").where("memberId", "=", memberId).execute();
    const rows = await lockTasks(tx, assigned.map((row) => row.taskId));
    if (rows.length === 0) return;
    const ids = rows.map((row) => row.id);
    await tx.deleteFrom("maintenance_task_assignee").where("memberId", "=", memberId).where("taskId", "in", ids).execute();
    const left = await fixedAssignees(tx, ids);
    const orphaned = rows.filter((row) => row.assigneeMode === "FIXED" && !left.has(row.id));
    if (orphaned.length > 0) {
      await tx
        .updateTable("maintenance_task")
        .set({ assigneeMode: "ANYONE", updatedAt: now })
        .where("id", "in", orphaned.map((row) => row.id))
        .execute();
    }
    const orphanIds = new Set(orphaned.map((row) => row.id));
    await syncRows({ householdId, db: tx, actor: { kind: "system", memberId: null }, now }, rows.map((row) => (orphanIds.has(row.id) ? { ...row, assigneeMode: "ANYONE" as const } : row)));

    const managers = await tx.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").where("role", "in", ["OWNER", "ADMIN"]).execute();
    for (const row of orphaned) {
      // De una ya terminada no hay nada que repartir.
      if (row.status !== "ACTIVE" && row.status !== "PAUSED") continue;
      await notifyFrom(
        { householdId, db: tx, actorMemberId: actor.memberId, now },
        {
          type: "maintenance.task.unassigned",
          recipients: managers.map((member) => member.id),
          titleKey: "maintenance.notification.taskUnassigned.title",
          bodyKey: "maintenance.notification.taskUnassigned.body",
          params: { title: row.title },
          ref: taskRef(row.id),
          dedupeKey: `maintenance:task:${row.id}:unassigned:${memberId}`,
        },
      );
    }
  });
}
