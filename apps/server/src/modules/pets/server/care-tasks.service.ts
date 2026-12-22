import { MAX_CARE_TASKS } from "@fogarr/module-pets/domain/care-schedule";
import type { CareTask } from "@fogarr/module-pets/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom, loadRotations } from "@/core/reminders";
import { removeRotationFrom, upsertRotationFrom } from "@/core/rotations";
import { lockCareTask } from "./care-reminders";
import { isCurrent, lockCurrentPet, readPet, sourceOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { petsById } from "./day";
import { invalid, notFound, petNotActive } from "./errors";
import { careTaskQuery, careTaskRef, fixedAssignees, settleRoutine, type CareTaskRow } from "./routine-reminders";

// Rutinas de cuidado (RF-MAS-100 y RF-MAS-101). Los avisos y los turnos son del núcleo: aquí se guarda qué
// toca, cuándo y a quién, y `settleRoutine` los pone al día.

async function toCareTasks(ctx: HouseholdContext, db: TenantDb, rows: readonly CareTaskRow[]): Promise<CareTask[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [fixed, rotations, pets] = await Promise.all([fixedAssignees(db, ids, { activeOnly: true }), loadRotations(db, { refs: ids.map(careTaskRef) }), petsById(db)]);
  const canManage = ctx.can("pets.care.manage");
  return rows.map((row) => {
    const rotation = row.assignment === "ROTATION" ? rotations.find((item) => item.ref?.entityId === row.id) : undefined;
    return {
      id: row.id,
      petId: row.petId,
      petName: row.petId === null ? null : (pets.get(row.petId)?.name ?? null),
      kind: row.kind,
      title: row.title,
      daysOfWeek: row.daysOfWeek,
      timesOfDay: row.timesOfDay,
      assignment: row.assignment,
      assigneeMemberIds: row.assignment === "FIXED" ? (fixed.get(row.id) ?? []) : [],
      rotation: rotation && rotation.anchorDate !== null ? { mode: rotation.mode, anchorDate: rotation.anchorDate, memberIds: rotation.memberIds } : null,
      notifyAfterMinutes: row.notifyAfterMinutes,
      showInCalendar: row.showInCalendar,
      isActive: row.isActive,
      createdByMemberId: row.createdByMemberId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canUpdate: canManage,
      canDelete: canManage,
    };
  });
}

async function careTaskOf(ctx: HouseholdContext, db: TenantDb, id: string): Promise<CareTask> {
  const row = await careTaskQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Rutina");
  return (await toCareTasks(ctx, db, [row]))[0] as CareTask;
}

// ---------------------------------------------------------------------------------------
// A quién le toca

type Rotation = { mode: "DAY" | "WEEK"; anchorDate: PlainDate; memberIds: string[] };
interface Assignment {
  mode: CareTaskRow["assignment"];
  fixed: string[];
  /** `null`: los turnos que ya tenía. */
  rotation: Rotation | null;
}
type AssignmentInput = Pick<In["careTasks"]["update"], "assignment" | "assigneeMemberIds" | "rotation">;
const ANYONE: Assignment = { mode: "ANYONE", fixed: [], rotation: null };

async function assertActiveMembers(tx: TenantDb, field: string, memberIds: readonly string[]): Promise<void> {
  if (new Set(memberIds).size !== memberIds.length) throw invalid(field, "Hay un miembro repetido");
  const found = await tx.selectFrom("core_member").select("id").where("id", "in", [...memberIds]).where("status", "=", "ACTIVE").execute();
  if (found.length !== memberIds.length) throw invalid(field, "Solo se puede asignar a miembros activos del hogar");
}

/** Lo pedido sobre lo que había. Sin `assignment`, lo dicen los miembros enviados. */
async function resolveAssignment(tx: TenantDb, input: AssignmentInput, current: Assignment): Promise<Assignment> {
  const { assigneeMemberIds, rotation } = input;
  const mode = input.assignment ?? (rotation ? "ROTATION" : assigneeMemberIds?.length ? "FIXED" : current.mode);
  if (mode !== "FIXED" && assigneeMemberIds?.length) throw invalid("assigneeMemberIds", "Los asignados fijos solo van con la asignación fija");
  if (mode !== "ROTATION" && rotation) throw invalid("rotation", "Los turnos solo van con la asignación por turnos");
  if (mode === "ANYONE") return ANYONE;
  if (mode === "FIXED") {
    const fixed = assigneeMemberIds ?? current.fixed;
    if (fixed.length === 0) throw invalid("assigneeMemberIds", "Elige al menos un miembro");
    if (assigneeMemberIds !== undefined) await assertActiveMembers(tx, "assigneeMemberIds", fixed);
    return { mode, fixed, rotation: null };
  }
  if (rotation === undefined && current.mode === "ROTATION") return { mode, fixed: [], rotation: null };
  if (!rotation) throw invalid("rotation", "Indica los turnos");
  await assertActiveMembers(tx, "rotation", rotation.memberIds);
  return { mode, fixed: [], rotation };
}

/** Guarda la asignación de una rutina bloqueada, ANTES de poner al día sus avisos. Lo que deja de valer se quita. */
async function saveAssignment(ctx: HouseholdContext, tx: TenantDb, careTaskId: string, next: Assignment, current: Assignment): Promise<boolean> {
  const added = next.fixed.filter((id) => !current.fixed.includes(id));
  const removed = current.fixed.filter((id) => !next.fixed.includes(id));
  if (removed.length > 0) await tx.deleteFrom("pets_care_task_assignee").where("careTaskId", "=", careTaskId).where("memberId", "in", removed).execute();
  if (added.length > 0) await tx.insertInto("pets_care_task_assignee").values(added.map((memberId) => ({ id: createId(), careTaskId, memberId, createdAt: ctx.now, updatedAt: ctx.now }))).execute();
  const source = sourceOf(ctx, tx);
  const ref = careTaskRef(careTaskId);
  let rotated = false;
  if (next.mode === "ROTATION" && next.rotation !== null) {
    const [before] = await loadRotations(tx, { refs: [ref] });
    const { mode, anchorDate, memberIds } = next.rotation;
    rotated = before?.mode !== mode || before.anchorDate !== anchorDate || before.memberIds.join() !== memberIds.join();
    if (rotated) await upsertRotationFrom(source, ref, next.rotation);
  } else if (next.mode !== "ROTATION" && current.mode === "ROTATION") await removeRotationFrom(source, ref);
  return rotated || added.length + removed.length > 0;
}

// ---------------------------------------------------------------------------------------
// Servicio

export async function listCareTasks(ctx: HouseholdContext, input: In["careTasks"]["list"], _t: Translate): Promise<Out["careTasks"]["list"]> {
  requirePermission(ctx, "pets.care.read");
  const { petId } = input;
  let query = careTaskQuery(ctx.db);
  if (petId !== undefined) {
    await readPet(ctx, petId);
    query = query.where("petId", "=", petId);
  }
  const page = toPage(
    await keysetPage(query, {
      table: "pets_care_task",
      orderBy: [{ column: "isActive", direction: "desc" }, { column: "createdAt", direction: "asc" }, { column: "id", direction: "asc" }],
      query: input as PageQuery,
    }).execute(),
    input as PageQuery,
    (row) => row,
  );
  return { items: await toCareTasks(ctx, ctx.db, page.items), nextCursor: page.nextCursor };
}

export async function getCareTask(ctx: HouseholdContext, input: In["careTasks"]["get"], _t: Translate): Promise<Out["careTasks"]["get"]> {
  requirePermission(ctx, "pets.care.read");
  return careTaskOf(ctx, ctx.db, input.careTaskId);
}

/** Con el nombre de la mascota y no el título: es texto libre y podría nombrar un medicamento. */
const emitCareTask = (ctx: HouseholdContext, tx: TenantDb, verb: "created" | "updated" | "deleted", task: CareTaskRow, pet: PetRow | null): Promise<void> =>
  emit(ctx, `pets.careTask.${verb}`, { careTaskId: task.id, ...(task.petId === null ? {} : { petId: task.petId }) }, {
    tx,
    ref: careTaskRef(task.id),
    ...(pet === null ? { summaryKey: `pets.activity.sharedCareTask.${verb}` } : { summaryParams: { pet: pet.name } }),
  });

export async function createCareTask(ctx: HouseholdContext, input: In["careTasks"]["create"], _t: Translate): Promise<Out["careTasks"]["create"]> {
  requirePermission(ctx, "pets.care.manage");
  return ctx.db.transaction(async (tx) => {
    // Dos altas a la vez no pueden pasar juntas del límite.
    await tx.lockKey("pets.careTask.limit");
    const pet = input.petId == null ? null : await lockCurrentPet(tx, input.petId);
    const { count } = await tx.selectFrom("pets_care_task").select((eb) => eb.fn.countAll<string>().as("count")).executeTakeFirstOrThrow();
    if (Number(count) >= MAX_CARE_TASKS) throw invalid("title", `No caben más de ${MAX_CARE_TASKS} rutinas en un hogar`);
    const assignment = await resolveAssignment(tx, input, ANYONE);
    const row = await tx
      .insertInto("pets_care_task")
      .values({
        id: createId(),
        petId: pet?.id ?? null,
        kind: input.kind,
        title: input.title,
        daysOfWeek: [...input.daysOfWeek].sort((a, b) => a - b),
        timesOfDay: [...input.timesOfDay].sort(),
        assignment: assignment.mode,
        notifyAfterMinutes: input.notifyAfterMinutes ?? null,
        showInCalendar: input.showInCalendar ?? false,
        isActive: true,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await saveAssignment(ctx, tx, row.id, assignment, ANYONE);
    await settleRoutine(sourceOf(ctx, tx), row, pet, ctx.household.timezone);
    await emitCareTask(ctx, tx, "created", row, pet);
    return careTaskOf(ctx, tx, row.id);
  });
}

const sameList = (a: readonly unknown[], b: readonly unknown[]) => [...a].sort().join() === [...b].sort().join();

export async function updateCareTask(ctx: HouseholdContext, input: In["careTasks"]["update"], _t: Translate): Promise<Out["careTasks"]["update"]> {
  requirePermission(ctx, "pets.care.manage");
  return ctx.db.transaction(async (tx) => {
    const locked = await lockCareTask(tx, input.careTaskId, input.petId);
    if (!locked) throw notFound("Rutina");
    const { task, pets } = locked;
    const petId = input.petId === undefined ? task.petId : input.petId;
    const pet = petId === null ? null : pets.get(petId);
    if (pet === undefined) throw notFound("Mascota");
    if (pet !== null && !isCurrent(pet)) throw petNotActive();

    const current: Assignment = { mode: task.assignment, fixed: (await fixedAssignees(tx, [task.id])).get(task.id) ?? [], rotation: null };
    const assignment = await resolveAssignment(tx, input, current);
    const reassigned = await saveAssignment(ctx, tx, task.id, assignment, current);
    const wanted = {
      petId,
      assignment: assignment.mode,
      kind: input.kind ?? task.kind,
      title: input.title ?? task.title,
      notifyAfterMinutes: input.notifyAfterMinutes === undefined ? task.notifyAfterMinutes : input.notifyAfterMinutes,
      showInCalendar: input.showInCalendar ?? task.showInCalendar,
      isActive: input.isActive ?? task.isActive,
    };
    const daysOfWeek = [...(input.daysOfWeek ?? task.daysOfWeek)].sort((a, b) => a - b);
    const timesOfDay = [...(input.timesOfDay ?? task.timesOfDay)].sort();
    const changed = Object.entries(wanted).some(([key, value]) => task[key as keyof CareTaskRow] !== value) || !sameList(daysOfWeek, task.daysOfWeek) || !sameList(timesOfDay, task.timesOfDay);
    if (changed || reassigned) {
      const row = await tx.updateTable("pets_care_task").set({ ...wanted, daysOfWeek, timesOfDay, updatedAt: ctx.now }).where("id", "=", task.id).returningAll().executeTakeFirstOrThrow();
      await settleRoutine(sourceOf(ctx, tx), row, pet, ctx.household.timezone);
      await emitCareTask(ctx, tx, "updated", row, pet);
    }
    return careTaskOf(ctx, tx, task.id);
  });
}

export async function removeCareTask(ctx: HouseholdContext, input: In["careTasks"]["remove"], _t: Translate): Promise<Out["careTasks"]["remove"]> {
  requirePermission(ctx, "pets.care.manage");
  return ctx.db.transaction(async (tx) => {
    const locked = await lockCareTask(tx, input.careTaskId);
    if (!locked) throw notFound("Rutina");
    const { task, pets } = locked;
    const source = sourceOf(ctx, tx);
    await cancelForFrom(source, careTaskRef(task.id));
    await removeRotationFrom(source, careTaskRef(task.id));
    // Lo ya hecho se queda, con su título: la clave ajena solo le quita el enlace.
    await tx.deleteFrom("pets_care_log").where("careTaskId", "=", task.id).where("undoneAt", "is not", null).execute();
    await tx.deleteFrom("pets_care_task").where("id", "=", task.id).execute();
    await emitCareTask(ctx, tx, "deleted", task, task.petId === null ? null : (pets.get(task.petId) ?? null));
    return { id: task.id, deleted: true as const };
  });
}
