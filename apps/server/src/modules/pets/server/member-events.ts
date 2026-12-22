import type { EventHandler } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { lockCareTask } from "./care-reminders";
import { lockIfExists, timezoneOf, type PetsSource } from "./common";
import { refreshPet } from "./reminders-sync";
import { careTaskRef, settleRoutine } from "./routine-reminders";

/**
 * `core.member.left` (RF-MAS-105): quien se va deja de ser responsable de sus mascotas y de sus rutinas de
 * asignación fija; de los turnos lo saca el núcleo. Repetir la entrega no encuentra nada que quitar.
 */
export const onMemberLeft: EventHandler = async ({ payload, householdId, db, actor, now }) => {
  const { memberId } = payload as { memberId: string };
  // Quien ha vuelto antes de que se procesara su baja: lo que tiene asignado es suyo (RF-NUC-40).
  const back = await db.selectFrom("core_member").select("id").where("id", "=", memberId).where("status", "=", "ACTIVE").executeTakeFirst();
  if (!back) await releaseMember({ householdId, db, actor, now }, memberId);
};

/** Lo mismo para quien salió con el módulo desactivado: el bus no entrega esas bajas. Lo llama el repaso diario. */
export async function releaseDeparted(source: PetsSource): Promise<void> {
  const departed = await source.db
    .selectFrom("core_member")
    .select("id")
    .where("status", "<>", "ACTIVE")
    .where((eb) =>
      eb.or([
        eb("id", "in", eb.selectFrom("pets_care_task_assignee").select("memberId")),
        eb("id", "in", eb.selectFrom("pets_pet").select("primaryCarerMemberId").where("primaryCarerMemberId", "is not", null).$castTo<{ primaryCarerMemberId: string }>()),
      ]),
    )
    .orderBy("id")
    .execute();
  for (const { id } of departed) await releaseMember(source, id);
}

/** Cada mascota y cada rutina en su transacción: ninguna espera a las demás. */
async function releaseMember({ householdId, db, actor, now }: PetsSource, memberId: string): Promise<void> {
  const system = { kind: "system" as const, memberId: null };
  for (const { id } of await db.selectFrom("pets_pet").select("id").where("primaryCarerMemberId", "=", memberId).orderBy("id").execute()) {
    await db.transaction(async (tx) => {
      const pet = await lockIfExists(tx, id);
      if (pet?.primaryCarerMemberId !== memberId) return;
      await tx.updateTable("pets_pet").set({ primaryCarerMemberId: null, updatedAt: now }).where("id", "=", id).execute();
      await refreshPet({ householdId, db: tx, actor: system, now }, id);
    });
  }
  for (const { careTaskId } of await db.selectFrom("pets_care_task_assignee").select("careTaskId").where("memberId", "=", memberId).orderBy("careTaskId").execute()) {
    await db.transaction(async (tx) => {
      const locked = await lockCareTask(tx, careTaskId);
      if (!locked) return;
      const removed = await tx.deleteFrom("pets_care_task_assignee").where("careTaskId", "=", careTaskId).where("memberId", "=", memberId).executeTakeFirst();
      if (Number(removed.numDeletedRows) === 0) return;
      const left = await tx.selectFrom("pets_care_task_assignee").select("id").where("careTaskId", "=", careTaskId).limit(1).executeTakeFirst();
      const orphaned = locked.task.assignment === "FIXED" && !left;
      const task = orphaned ? await tx.updateTable("pets_care_task").set({ assignment: "ANYONE", updatedAt: now }).where("id", "=", careTaskId).returningAll().executeTakeFirstOrThrow() : locked.task;
      const pet = task.petId === null ? null : locked.pets.get(task.petId);
      if (pet !== undefined) await settleRoutine({ householdId, db: tx, actor: system, now }, task, pet, await timezoneOf(tx));
      // De una desactivada no hay nada que repartir.
      if (!orphaned || !task.isActive) return;
      const managers = await tx.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").where("role", "in", ["OWNER", "ADMIN"]).execute();
      await notifyFrom(
        { householdId, db: tx, actorMemberId: actor.memberId, now },
        {
          type: "pets.care.unassigned",
          recipients: managers.map((member) => member.id),
          titleKey: "pets.notification.careUnassigned.title",
          bodyKey: "pets.notification.careUnassigned.body",
          params: { routine: task.title },
          ref: careTaskRef(careTaskId),
          dedupeKey: `pets:care:${careTaskId}:unassigned:${memberId}`,
        },
      );
    });
  }
}
