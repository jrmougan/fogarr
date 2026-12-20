import { listAudience, type ListVisibilityFacts } from "@fogarr/module-lists/domain/visibility";
import { unionAudience, type SyncOp, type SyncRecord } from "@/core/sync";

// Cambios de Listas para la sincronización (RF-NUC-161, RF-LIS-17): qué se anota y a quién se
// entrega. Toda escritura de `lists_list` o `lists_item` termina con UNA llamada a
// `recordChanges` de `@/core/sync`, después de todas sus escrituras. Como cada escritura de un
// elemento sube la revisión de su lista, se anotan la lista Y el elemento.
//
// `before`: cómo estaba la lista antes, si ha cambiado quién la ve (o, para un elemento, la lista
// de la que viene si se ha movido). Quien deja de verla recibe una retirada.

const audienceOf = (list: ListVisibilityFacts, before: ListVisibilityFacts) => unionAudience(listAudience(before), listAudience(list));

export function listChange(list: ListVisibilityFacts & { id: string }, op: SyncOp = "UPSERT", before: ListVisibilityFacts = list): SyncRecord {
  return { ref: { moduleId: "lists", entityType: "list", entityId: list.id }, op, audience: audienceOf(list, before) };
}

/** Un cambio por elemento. `list` es la lista en la que quedan. */
export function itemChanges(itemIds: readonly string[], op: SyncOp, list: ListVisibilityFacts, before: ListVisibilityFacts = list): SyncRecord[] {
  const audience = audienceOf(list, before);
  return itemIds.map((entityId) => ({ ref: { moduleId: "lists", entityType: "listItem", entityId }, op, audience }));
}
