import type { TenantDb } from "@/core/db";
import type { EventHandler, HouseholdContext } from "@/core/kernel";
import { recordChanges } from "@/core/sync";
import { lockHousehold } from "./access";
import { itemChanges, listChange } from "./changes";
import type { ListRow } from "./lists.repo";

// `core.member.left` (docs/spec/03-listas.md, apartado 9.2). Cuando un miembro pasa a `LEFT`
// o `REMOVED`:
//  - sus elementos PENDIENTES quedan sin asignar (RF-LIS-15 CA5); los marcados conservan la
//    asignación (son historia) hasta que alguien los desmarca (`items.service.ts`);
//  - sus listas PRIVADAS se archivan: siguen sin ser visibles para nadie.
// Cada lista tocada sube su revisión. Idempotente: repetir la entrega no encuentra nada que
// cambiar. No anota actividad: lo que cambia o es privado o es de elementos (apartado 9.1).
// Los cambios se anotan para la sincronización en una sola llamada, al final (RF-NUC-161).
// TODO(lists): purgar las privadas archivadas de quien se fue (ajustes, ADMIN) es v1.

/** Lo que hace falta para saber a quién se entrega cada cambio. */
const LIST_FACTS = ["id", "visibility", "ownerMemberId", "createdByMemberId", "sharedWithMemberIds"] as const;
type ListFacts = Pick<ListRow, (typeof LIST_FACTS)[number]>;

export const onMemberLeft: EventHandler = async (delivery) => {
  // Lo que aparece mientras se espera un bloqueo queda para la pasada siguiente, en su propia
  // transacción: escribirlo en la misma sería bloquear su lista fuera de orden. Termina: fuera del
  // hogar nadie recibe ya asignaciones ni listas privadas, y si vuelve, se para.
  const { memberId } = delivery.payload as { memberId: string };
  while (await releaseLists(delivery, [memberId]));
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
  if (departed.length > 0) await releaseLists(ctx, departed.map((row) => row.id));
}

/** Una pasada: escribe SOLO en las listas que ha bloqueado. `false` si no quedaba nada. */
async function releaseLists(source: { db: TenantDb; now: Date }, candidates: readonly string[]): Promise<boolean> {
  return source.db.transaction(async (tx) => {
    // Primero las listas, como en los servicios (que bloquean la lista y después sus elementos)
    // y en un orden fijo: al revés, un marcado simultáneo acabaría en interbloqueo.
    const locked = await tx
      .selectFrom("lists_list")
      .select("id")
      .where((eb) =>
        eb.or([
          eb.and([eb("visibility", "=", "PRIVATE"), eb("ownerMemberId", "in", [...candidates]), eb("archivedAt", "is", null)]),
          eb("id", "in", eb.selectFrom("lists_item").select("listId").where("assignedToMemberId", "in", [...candidates]).where("isChecked", "=", false)),
        ]),
      )
      .orderBy("id")
      .forUpdate()
      .execute();
    if (locked.length === 0) return false;
    // Quien ha vuelto antes de que se procesara su baja: lo que tiene ahora es suyo (RF-NUC-40).
    await lockHousehold(tx);
    const active = await tx.selectFrom("core_member").select("id").where("id", "in", [...candidates]).where("status", "=", "ACTIVE").execute();
    const departed = candidates.filter((id) => !active.some((row) => row.id === id));
    if (departed.length === 0) return false;
    const lockedIds = locked.map((row) => row.id);
    const items = await tx
      .updateTable("lists_item")
      .set({ assignedToMemberId: null, updatedAt: source.now })
      .where("assignedToMemberId", "in", departed)
      .where("isChecked", "=", false)
      .where("listId", "in", lockedIds)
      .returning(["id", "listId"])
      .execute();
    const listIds = [...new Set(items.map((row) => row.listId))];
    // Cada lista tocada, una vez, aunque caiga en los dos casos.
    const lists = new Map<string, ListFacts>();
    if (listIds.length > 0) {
      const touched = await tx
        .updateTable("lists_list")
        .set((eb) => ({ revision: eb("revision", "+", 1) }))
        .where("id", "in", listIds)
        .returning(LIST_FACTS)
        .execute();
      for (const list of touched) lists.set(list.id, list);
    }
    const archived = await tx
      .updateTable("lists_list")
      .set((eb) => ({ archivedAt: source.now, updatedAt: source.now, revision: eb("revision", "+", 1) }))
      .where("visibility", "=", "PRIVATE")
      .where("ownerMemberId", "in", departed)
      .where("archivedAt", "is", null)
      .where("id", "in", lockedIds)
      .returning(LIST_FACTS)
      .execute();
    for (const list of archived) lists.set(list.id, list);
    await recordChanges(tx, source, [
      ...[...lists.values()].map((list) => listChange(list)),
      ...[...lists.values()].flatMap((list) => itemChanges(items.filter((item) => item.listId === list.id).map((item) => item.id), "UPSERT", list)),
    ]);
    return true;
  });
}
