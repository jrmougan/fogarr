import type { MaintenanceAssigneeMode } from "@fogarr/module-maintenance/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { cancelPendingDelivery, notify } from "@/core/notifications";
import { removeRotationFrom, upsertRotationFrom } from "@/core/rotations";
import { sourceOf } from "./common";
import { invalid } from "./errors";
import { assertActiveMembers, taskRef, type TaskRow } from "./task-records";

// A quién le toca una tarea (RF-MAN-29 y RF-MAN-30): cualquiera, unos miembros fijos
// (`maintenance_task_assignee`) o por turnos (`@/core/rotations`, que guarda miembros, orden y turno).

export interface AssignmentInput {
  assigneeMode?: MaintenanceAssigneeMode | undefined;
  assigneeMemberIds?: string[] | undefined;
  rotationMemberIds?: string[] | undefined;
}

export interface Assignment {
  mode: MaintenanceAssigneeMode;
  /** Los fijos, sin repetir; vacío si no es `FIXED`. */
  fixed: string[];
  /** Por turnos, en orden; `null`: los que ya tenía. */
  rotation: string[] | null;
}

const NOBODY: Assignment = { mode: "ANYONE", fixed: [], rotation: null };

/**
 * Lo pedido, comprobado contra lo que había. Sin `assigneeMode`, lo dicen los miembros enviados.
 * 422 si los miembros no van con el modo, faltan, se repiten en un turno o no son activos.
 */
export async function resolveAssignment(tx: TenantDb, input: AssignmentInput, recurring: boolean, current: Assignment = NOBODY): Promise<Assignment> {
  const { assigneeMemberIds, rotationMemberIds } = input;
  const mode = input.assigneeMode ?? (rotationMemberIds?.length ? "ROTATION" : assigneeMemberIds?.length ? "FIXED" : current.mode);
  if (mode !== "FIXED" && assigneeMemberIds?.length) throw invalid("assigneeMemberIds", "Los asignados fijos solo van con el modo FIXED");
  if (mode !== "ROTATION" && rotationMemberIds?.length) throw invalid("rotationMemberIds", "Los turnos solo van con el modo ROTATION");
  if (mode === "ANYONE") return NOBODY;
  if (mode === "FIXED") {
    const fixed = [...new Set(assigneeMemberIds ?? current.fixed)];
    if (fixed.length === 0) throw invalid("assigneeMemberIds", "Elige al menos un miembro");
    if (assigneeMemberIds !== undefined) await assertActiveMembers(tx, fixed, "assigneeMemberIds");
    return { mode, fixed, rotation: null };
  }
  // Una puntual no tiene a quién pasarle el turno.
  if (!recurring) throw invalid("assigneeMode", "Solo una tarea periódica se reparte por turnos");
  if (rotationMemberIds === undefined && current.mode === "ROTATION") return { mode, fixed: [], rotation: null };
  if (!rotationMemberIds?.length) throw invalid("rotationMemberIds", "Elige al menos un miembro");
  if (new Set(rotationMemberIds).size !== rotationMemberIds.length) throw invalid("rotationMemberIds", "Un miembro solo puede estar una vez en los turnos");
  await assertActiveMembers(tx, rotationMemberIds, "rotationMemberIds");
  return { mode, fixed: [], rotation: rotationMemberIds };
}

/**
 * Guarda los asignados de una tarea bloqueada, ANTES de sincronizar su recordatorio. Cambiar los
 * miembros de un turno conserva a quién le toca, si sigue en la lista. Devuelve los fijos nuevos.
 */
export async function saveAssignment(ctx: HouseholdContext, tx: TenantDb, taskId: string, next: Assignment, previous: Assignment = NOBODY): Promise<string[]> {
  const added = next.fixed.filter((id) => !previous.fixed.includes(id));
  const removed = previous.fixed.filter((id) => !next.fixed.includes(id));
  if (removed.length > 0) await tx.deleteFrom("maintenance_task_assignee").where("taskId", "=", taskId).where("memberId", "in", removed).execute();
  if (added.length > 0) {
    await tx
      .insertInto("maintenance_task_assignee")
      .values(added.map((memberId) => ({ id: createId(), taskId, memberId, createdAt: ctx.now, updatedAt: ctx.now })))
      .execute();
  }
  const source = sourceOf(ctx, tx);
  if (next.mode === "ROTATION") {
    if (next.rotation !== null) await upsertRotationFrom(source, taskRef(taskId), { mode: "OCCURRENCE", memberIds: next.rotation });
  } else if (previous.mode === "ROTATION") {
    await removeRotationFrom(source, taskRef(taskId));
  }
  return added;
}

/** Hecha, saltada o borrada: el aviso de que se la asignaron ya no hace falta por correo. */
export const forgetAssigned = (tx: TenantDb, taskId: string): Promise<void> => cancelPendingDelivery(tx, { types: ["maintenance.task.assigned"], ref: taskRef(taskId) });

/** «Te han asignado una tarea», a los asignados fijos nuevos que no sean quien escribe (apartado 8.4). */
export async function notifyAssigned(ctx: HouseholdContext, tx: TenantDb, row: TaskRow, added: readonly string[]): Promise<void> {
  const recipients = added.filter((id) => id !== ctx.member.id);
  if (recipients.length === 0 || row.status !== "ACTIVE" || row.nextDueDate === null) return;
  await notify(
    ctx,
    {
      type: "maintenance.task.assigned",
      recipients,
      titleKey: "maintenance.notification.taskAssigned.title",
      bodyKey: "maintenance.notification.taskAssigned.body",
      params: { title: row.title, date: Date.parse(`${row.nextDueDate}T00:00:00Z`) },
      ref: taskRef(row.id),
      // Quitarla y volver a asignarla es otro aviso.
      dedupeKey: `maintenance:task:${row.id}:assigned:${ctx.now.toISOString()}`,
    },
    { tx },
  );
}
