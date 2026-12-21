import type { EventDelivery, EventHandler } from "@/core/kernel";
import { recordChanges } from "@/core/sync";
import { lockedMember } from "./access";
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
const LIST_FACTS = ["id", "visibility", "ownerMemberId", "createdByMemberId"] as const;
type ListFacts = Pick<ListRow, (typeof LIST_FACTS)[number]>;

export const onMemberLeft: EventHandler = async (delivery) => {
  // Lo que aparece mientras se espera un bloqueo queda para la pasada siguiente, en su propia
  // transacción: escribirlo en la misma sería bloquear su lista fuera de orden. Termina: fuera del
  // hogar nadie recibe ya asignaciones ni listas privadas, y si vuelve, se para.
  while (await releaseLists(delivery));
};

/** Una pasada: escribe SOLO en las listas que ha bloqueado. `false` si no quedaba nada. */
async function releaseLists(delivery: EventDelivery): Promise<boolean> {
  const { memberId } = delivery.payload as { memberId: string };
  return delivery.db.transaction(async (tx) => {
    // Primero las listas, como en los servicios (que bloquean la lista y después sus elementos)
    // y en un orden fijo: al revés, un marcado simultáneo acabaría en interbloqueo.
    const locked = await tx
      .selectFrom("lists_list")
      .select("id")
      .where((eb) =>
        eb.or([
          eb.and([eb("visibility", "=", "PRIVATE"), eb("ownerMemberId", "=", memberId), eb("archivedAt", "is", null)]),
          eb("id", "in", eb.selectFrom("lists_item").select("listId").where("assignedToMemberId", "=", memberId).where("isChecked", "=", false)),
        ]),
      )
      .orderBy("id")
      .forUpdate()
      .execute();
    if (locked.length === 0) return false;
    // Ha vuelto antes de que se procesara su baja: lo que tiene ahora es suyo (RF-NUC-40).
    if ((await lockedMember(tx, memberId))?.status === "ACTIVE") return false;
    const lockedIds = locked.map((row) => row.id);
    const items = await tx
      .updateTable("lists_item")
      .set({ assignedToMemberId: null, updatedAt: delivery.now })
      .where("assignedToMemberId", "=", memberId)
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
      .set((eb) => ({ archivedAt: delivery.now, updatedAt: delivery.now, revision: eb("revision", "+", 1) }))
      .where("visibility", "=", "PRIVATE")
      .where("ownerMemberId", "=", memberId)
      .where("archivedAt", "is", null)
      .where("id", "in", lockedIds)
      .returning(LIST_FACTS)
      .execute();
    for (const list of archived) lists.set(list.id, list);
    await recordChanges(tx, delivery, [
      ...[...lists.values()].map((list) => listChange(list)),
      ...[...lists.values()].flatMap((list) => itemChanges(items.filter((item) => item.listId === list.id).map((item) => item.id), "UPSERT", list)),
    ]);
    return true;
  });
}
