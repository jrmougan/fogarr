import type { EventHandler } from "@/core/kernel";

// `core.member.left` (docs/spec/03-listas.md, apartado 9.2). Cuando un miembro pasa a `LEFT`
// o `REMOVED`:
//  - sus elementos PENDIENTES quedan sin asignar (RF-LIS-15 CA5); los marcados conservan la
//    asignación (son historia);
//  - sus listas PRIVADAS se archivan: siguen sin ser visibles para nadie.
// Cada lista tocada sube su revisión. Idempotente: repetir la entrega no encuentra nada que
// cambiar. No anota actividad: lo que cambia o es privado o es de elementos (apartado 9.1).
// TODO(lists): purgar las privadas archivadas de quien se fue (ajustes, ADMIN) es v1.

export const onMemberLeft: EventHandler = async (delivery) => {
  const { memberId } = delivery.payload as { memberId: string };
  await delivery.db.transaction(async (tx) => {
    const touched = await tx
      .updateTable("lists_item")
      .set({ assignedToMemberId: null, updatedAt: delivery.now })
      .where("assignedToMemberId", "=", memberId)
      .where("isChecked", "=", false)
      .returning("listId")
      .execute();
    const listIds = [...new Set(touched.map((row) => row.listId))];
    if (listIds.length > 0) {
      await tx
        .updateTable("lists_list")
        .set((eb) => ({ revision: eb("revision", "+", 1) }))
        .where("id", "in", listIds)
        .execute();
    }
    await tx
      .updateTable("lists_list")
      .set((eb) => ({ archivedAt: delivery.now, updatedAt: delivery.now, revision: eb("revision", "+", 1) }))
      .where("visibility", "=", "PRIVATE")
      .where("ownerMemberId", "=", memberId)
      .where("archivedAt", "is", null)
      .execute();
  });
};
