import { listAudience, type ListVisibilityFacts } from "@fogarr/module-lists/domain/visibility";
import { unionAudience, type SyncOp, type SyncRecord } from "@/core/sync";

// Cambios de Listas para la sincronización (RF-NUC-161, RF-LIS-17): qué se anota y a quién se
// entrega. Toda escritura de una tabla replicada termina con UNA llamada a
// `recordChanges` de `@/core/sync`, después de todas sus escrituras. Como cada escritura de un
// elemento sube la revisión de su lista, se anotan la lista Y el elemento.
//
// `before`: cómo estaba la lista antes, si ha cambiado quién la ve (o, para un elemento, la lista
// de la que viene si se ha movido). Quien deja de verla recibe una retirada.

const audienceOf = (list: ListVisibilityFacts, before: ListVisibilityFacts) => unionAudience(listAudience(before), listAudience(list));

export function listChange(list: ListVisibilityFacts & { id: string }, op: SyncOp = "UPSERT", before: ListVisibilityFacts = list): SyncRecord {
  return { ref: { moduleId: "lists", entityType: "list", entityId: list.id }, op, audience: audienceOf(list, before) };
}

function childChanges(entityType: "listItem" | "listSection", ids: readonly string[], op: SyncOp, list: ListVisibilityFacts, before: ListVisibilityFacts): SyncRecord[] {
  const audience = audienceOf(list, before);
  return ids.map((entityId) => ({ ref: { moduleId: "lists", entityType, entityId }, op, audience }));
}

/** Un cambio por elemento. `list` es la lista en la que quedan. */
export const itemChanges = (itemIds: readonly string[], op: SyncOp, list: ListVisibilityFacts, before: ListVisibilityFacts = list): SyncRecord[] => childChanges("listItem", itemIds, op, list, before);

/** Un cambio por sección: las ven quienes ven su lista (RF-LIS-24). */
export const sectionChanges = (sectionIds: readonly string[], op: SyncOp, list: ListVisibilityFacts, before: ListVisibilityFacts = list): SyncRecord[] => childChanges("listSection", sectionIds, op, list, before);

/** Lo que es del hogar entero: sus pasillos (RF-LIS-27) y los artículos frecuentes (RF-LIS-20). */
export const householdChanges = (entityType: "listAisle" | "itemHistory", ids: readonly string[], op: SyncOp): SyncRecord[] =>
  ids.map((entityId) => ({ ref: { moduleId: "lists", entityType, entityId }, op, audience: null }));
