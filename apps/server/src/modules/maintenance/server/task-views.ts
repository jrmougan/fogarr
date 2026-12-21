import type { Task, TaskSummary } from "@fogarr/module-maintenance/domain/types";
import { isOverdue, previewDueDates } from "@fogarr/module-maintenance/domain/schedule";
import { nextAssignee } from "@fogarr/core/lib/rotation";
import type { HouseholdContext } from "@/core/kernel";
import { getRotationsFrom, type Rotation } from "@/core/rotations";
import { contactRefs, todayOf } from "./common";
import { lastInterventionsOfTask } from "./intervention-records";
import { checklistOf, fixedAssignees, recurrenceOf, taskRef, type TaskRow } from "./task-records";

// Tareas tal como las ven los clientes. Los nombres, los asignados y los turnos de un listado se
// leen por lotes: una consulta de cada, no una por tarea.

const UPCOMING_DATES = 3;
const RECENT_INTERVENTIONS = 5;

/** Turnos de las tareas repartidas por turnos, por tarea. */
export async function rotationsOf(ctx: Pick<HouseholdContext, "db" | "now">, rows: ReadonlyArray<Pick<TaskRow, "id" | "assigneeMode">>): Promise<Map<string, Rotation>> {
  const refs = rows.filter((row) => row.assigneeMode === "ROTATION").map((row) => taskRef(row.id));
  if (refs.length === 0) return new Map();
  return new Map((await getRotationsFrom(ctx, refs)).map((rotation) => [rotation.ref.entityId, rotation]));
}

const present = (ids: ReadonlyArray<string | null>) => [...new Set(ids.filter((id): id is string => id !== null))];
const byId = (rows: ReadonlyArray<{ id: string; name: string }>) => new Map(rows.map((row) => [row.id, row.name]));

function summarize(ctx: HouseholdContext, row: TaskRow, names: { property: string; asset: string | null; room: string | null }, turn: { assignees: string[]; next: string | null }): TaskSummary {
  return {
    id: row.id,
    propertyId: row.propertyId,
    propertyName: names.property,
    assetId: row.assetId,
    assetName: names.asset,
    roomId: row.roomId,
    roomName: names.room,
    title: row.title,
    status: row.status,
    priority: row.priority,
    recurrence: recurrenceOf(row),
    nextDueDate: row.nextDueDate,
    overdue: row.status === "ACTIVE" && isOverdue(row.nextDueDate, todayOf(ctx)),
    occurrenceSeq: row.occurrenceSeq,
    lastCompletedOn: row.lastCompletedOn,
    assigneeMode: row.assigneeMode,
    assigneeMemberIds: turn.assignees,
    nextAssigneeMemberId: turn.next,
    estimatedMinutes: row.estimatedMinutes,
    requiresProfessional: row.requiresProfessional,
    hasChecklist: checklistOf(row).length > 0,
    hasSupplies: row.supplies.length > 0,
    canComplete: row.status === "ACTIVE" && ctx.can("maintenance.task.complete"),
  };
}

export async function toSummaries(ctx: HouseholdContext, rows: readonly TaskRow[], known?: ReadonlyMap<string, Rotation>): Promise<TaskSummary[]> {
  if (rows.length === 0) return [];
  const { db } = ctx;
  const propertyIds = present(rows.map((row) => row.propertyId));
  const assetIds = present(rows.map((row) => row.assetId));
  const roomIds = present(rows.map((row) => row.roomId));
  const properties = byId(await db.selectFrom("maintenance_property").select(["id", "name"]).where("id", "in", propertyIds).execute());
  const assets = byId(assetIds.length === 0 ? [] : await db.selectFrom("maintenance_asset").select(["id", "name"]).where("id", "in", assetIds).execute());
  const rooms = byId(roomIds.length === 0 ? [] : await db.selectFrom("maintenance_room").select(["id", "name"]).where("id", "in", roomIds).execute());
  const fixed = await fixedAssignees(db, rows.filter((row) => row.assigneeMode === "FIXED").map((row) => row.id));
  const rotations = known ?? (await rotationsOf(ctx, rows));
  return rows.map((row) => {
    const rotation = rotations.get(row.id);
    const holder = rotation?.todayMemberId ?? null;
    return summarize(
      ctx,
      row,
      { property: properties.get(row.propertyId) ?? "", asset: row.assetId === null ? null : (assets.get(row.assetId) ?? null), room: row.roomId === null ? null : (rooms.get(row.roomId) ?? null) },
      rotation ? { assignees: holder === null ? [] : [holder], next: nextAssignee(rotation.memberIds, holder) } : { assignees: fixed.get(row.id) ?? [], next: null },
    );
  });
}

/** La ficha de una tarea, con sus próximas fechas y sus últimas veces. */
export async function toTask(ctx: HouseholdContext, row: TaskRow): Promise<Task> {
  const rotations = await rotationsOf(ctx, [row]);
  const summary = (await toSummaries(ctx, [row], rotations))[0] as TaskSummary;
  const contact = await contactRefs(ctx, [row.contactId]);
  const { anchorDate, seriesDate, nextDueDate } = row;
  return {
    ...summary,
    description: row.description,
    checklist: checklistOf(row),
    supplies: row.supplies,
    templateKey: row.templateKey,
    leadTimes: row.leadTimes,
    rotationMemberIds: rotations.get(row.id)?.memberIds ?? [],
    contactId: row.contactId,
    contact: contact(row.contactId),
    upcomingDates: row.status === "ACTIVE" && anchorDate !== null && seriesDate !== null && nextDueDate !== null ? previewDueDates(recurrenceOf(row), { anchorDate, seriesDate, dueDate: nextDueDate }, UPCOMING_DATES) : [],
    recentInterventions: await lastInterventionsOfTask(ctx, row.id, RECENT_INTERVENTIONS),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
