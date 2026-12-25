import type { MemberRole } from "@fogarr/core/kernel";
import { NO_MEMBER, SELECTABLE_VISIBILITIES, listAudience, visibilityChange, type ListVisibilityFacts, type SelectableVisibility } from "./visibility";

// Quién ve una lista, para enseñarlo y elegirlo (docs/spec/03-listas.md, RF-LIS-02 y RF-LIS-26). Quién decide
// de verdad es `visibility.ts`, que aplica el servidor.

/** Las visibilidades que esta persona puede poner a la lista, con la que ya tiene. */
export function visibilityOptions(actor: { memberId: string; role: MemberRole }, list: ListVisibilityFacts, isCreatorActive: boolean): SelectableVisibility[] {
  return SELECTABLE_VISIBILITIES.filter((target) => target === list.visibility || visibilityChange(actor, list, target, isCreatorActive) !== "forbidden");
}

/** Las demás personas que ven una lista restringida; `null` si no lo es. */
export function sharedWithOthers(list: ListVisibilityFacts, memberId: string): string[] | null {
  if (list.visibility !== "RESTRICTED") return null;
  return (listAudience(list) ?? []).filter((id) => id !== memberId && id !== NO_MEMBER);
}

/**
 * Lo que se pierde al cambiar quién ve una lista: `history`, las sugerencias aprendidas solo en ella y las
 * asignaciones de quien deja de verla (RF-LIS-20 CA4); `assignees`, solo las asignaciones; `null`, nada.
 */
export function visibilityLoss(from: string, to: string): "history" | "assignees" | null {
  if (from === to || to === "HOUSEHOLD") return null;
  if (from === "HOUSEHOLD") return "history";
  return from === "RESTRICTED" ? "assignees" : null;
}
