import type { EventHandler } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { fixedAssignees, lockTasks, taskRef } from "./task-records";
import { syncRows } from "./task-reminders";

/**
 * `core.member.left` (RF-MAN-31): quien se va deja de estar asignado a sus tareas fijas; de los
 * turnos lo saca el núcleo. La que se queda sin nadie pasa a «cualquiera» y se avisa a `OWNER` y
 * `ADMIN`. Repetir la entrega no encuentra nada que quitar.
 */
export const onMemberLeft: EventHandler = async (delivery) => {
  const { memberId } = delivery.payload as { memberId: string };
  const { householdId, now, actor } = delivery;
  await delivery.db.transaction(async (tx) => {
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
};
