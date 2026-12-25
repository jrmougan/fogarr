import type { EventHandler, HouseholdContext } from "@/core/kernel";
import type { ReminderSource } from "@/core/reminders";
import { recordChanges, type SyncRecord } from "@/core/sync";
import { lockHousehold } from "./access";
import { itemChanges, listChange, sectionChanges } from "./changes";
import { syncItemReminders, syncListReminders } from "./item-reminders";
import { findSections } from "./lists.repo";

// `core.member.left` (docs/spec/03-listas.md, apartado 9.2). Cuando un miembro pasa a `LEFT`
// o `REMOVED`:
//  - sus elementos PENDIENTES quedan sin asignar (RF-LIS-15 CA5); los marcados conservan la
//    asignación (son historia) hasta que alguien los desmarca (`items.service.ts`);
//  - sus listas PRIVADAS se archivan: siguen sin ser visibles para nadie;
//  - deja de estar entre las personas con las que se comparten las RESTRINGIDAS, también las archivadas:
//    si vuelve después, no las recupera (RF-LIS-26); quien vuelve antes de que se procese su baja (con el
//    módulo desactivado, por ejemplo) las conserva, como todo lo suyo (RF-LIS-06 CA5). Una restringida que ya no ve nadie se archiva como una privada.
// Cada lista tocada sube su revisión. Idempotente: repetir la entrega no encuentra nada que
// cambiar. No anota actividad: lo que cambia o es privado o es de elementos (apartado 9.1).
// Los cambios se anotan para la sincronización en una sola llamada, al final (RF-NUC-161).
// TODO(lists): purgar las privadas archivadas de quien se fue (ajustes, ADMIN) es v1.

export const onMemberLeft: EventHandler = async (delivery) => {
  // Lo que aparece mientras se espera un bloqueo queda para la pasada siguiente, en su propia
  // transacción: escribirlo en la misma sería bloquear su lista fuera de orden. Termina: fuera del
  // hogar nadie recibe ya asignaciones ni listas, y si vuelve, se para.
  const { memberId } = delivery.payload as { memberId: string };
  while (await releaseLists({ householdId: delivery.householdId, db: delivery.db, now: delivery.now }, [memberId]));
};

/**
 * Al activar el módulo (`lifecycle.onEnable`, RF-LIS-06 CA5): lo mismo, de una vez, para todos los
 * que ya no están. Con el módulo desactivado el bus no entrega sus bajas, y no las repite.
 *
 * Una sola pasada, en la transacción que activa el módulo. Esa transacción ya tiene el hogar
 * (`FOR KEY SHARE`), que solo hace esperar a otra baja: quien tiene una lista puede seguir. Y nada
 * aparece entretanto: toda baja confirmada antes la ve aquí, y a las demás las atiende el evento,
 * porque esperan a que el módulo ya esté activo.
 */
export async function releaseDeparted(ctx: HouseholdContext): Promise<void> {
  const departed = await ctx.db.selectFrom("core_member").select("id").where("status", "<>", "ACTIVE").execute();
  if (departed.length > 0) await releaseLists({ householdId: ctx.householdId, db: ctx.db, now: ctx.now }, departed.map((row) => row.id));
}

/** Una pasada: escribe SOLO en las listas que ha bloqueado. `false` si no quedaba nada. */
async function releaseLists(source: ReminderSource, candidates: readonly string[]): Promise<boolean> {
  return source.db.transaction(async (tx) => {
    // Primero las listas, como en los servicios (que bloquean la lista y después sus elementos)
    // y en un orden fijo: al revés, un marcado simultáneo acabaría en interbloqueo.
    const locked = await tx
      .selectFrom("lists_list")
      .selectAll()
      .where((eb) =>
        eb.or([
          eb.and([eb("visibility", "=", "PRIVATE"), eb("ownerMemberId", "in", [...candidates]), eb("archivedAt", "is", null)]),
          ...candidates.map((id) => eb(eb.val(id), "=", eb.fn.any("sharedWithMemberIds"))),
          // Las que creó, solo si ya no las ve nadie: las demás siguen como están.
          eb.and([
            eb("visibility", "=", "RESTRICTED"),
            eb("createdByMemberId", "in", [...candidates]),
            eb("archivedAt", "is", null),
            eb.not(eb.exists(eb.selectFrom("core_member").select("core_member.id").where("core_member.status", "=", "ACTIVE").where((member) => member("core_member.id", "=", member.fn.any("lists_list.sharedWithMemberIds"))))),
          ]),
          eb("id", "in", eb.selectFrom("lists_item").select("listId").where("assignedToMemberId", "in", [...candidates]).where("isChecked", "=", false)),
        ]),
      )
      .orderBy("id")
      .forUpdate("lists_list")
      .execute();
    if (locked.length === 0) return false;
    // Quien ha vuelto antes de que se procesara su baja: lo que tiene ahora es suyo (RF-NUC-40).
    await lockHousehold(tx);
    const active = new Set((await tx.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").execute()).map((row) => row.id));
    const departed = candidates.filter((id) => !active.has(id));
    if (departed.length === 0) return false;
    const items = await tx
      .updateTable("lists_item")
      .set({ assignedToMemberId: null, updatedAt: source.now })
      .where("assignedToMemberId", "in", departed)
      .where("isChecked", "=", false)
      .where("listId", "in", locked.map((row) => row.id))
      .returning(["id", "listId"])
      .execute();
    const changes: SyncRecord[] = [];
    for (const before of locked) {
      const sharedWithMemberIds = before.sharedWithMemberIds.filter((id) => !departed.includes(id));
      const isUnshared = sharedWithMemberIds.length !== before.sharedWithMemberIds.length;
      const isOrphan =
        (before.visibility === "PRIVATE" && before.ownerMemberId !== null && departed.includes(before.ownerMemberId)) ||
        (before.visibility === "RESTRICTED" && ![before.createdByMemberId, ...sharedWithMemberIds].some((id) => id !== null && active.has(id)));
      const isArchiving = isOrphan && before.archivedAt === null;
      const released = items.filter((item) => item.listId === before.id).map((item) => item.id);
      if (!isUnshared && !isArchiving && released.length === 0) continue;
      // Una sola vez cada lista, aunque caiga en varios casos.
      const list = await tx
        .updateTable("lists_list")
        .set({ sharedWithMemberIds, revision: before.revision + 1, ...(isArchiving ? { archivedAt: source.now } : {}), ...(isUnshared || isArchiving ? { updatedAt: source.now } : {}) })
        .where("id", "=", before.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      if (isArchiving) await syncListReminders({ ...source, db: tx }, list);
      else await syncItemReminders({ ...source, db: tx }, list, released);
      // Si ha cambiado quién la ve, todo su contenido, con los de antes y los de ahora.
      const itemIds = isUnshared ? (await tx.selectFrom("lists_item").select("id").where("listId", "=", list.id).orderBy("id").execute()).map((item) => item.id) : released;
      const sectionIds = isUnshared ? (await findSections(tx, list.id)).map((section) => section.id) : [];
      changes.push(listChange(list, "UPSERT", before), ...itemChanges(itemIds, "UPSERT", list, before), ...sectionChanges(sectionIds, "UPSERT", list, before));
    }
    await recordChanges(tx, source, changes);
    return true;
  });
}
