// Lo que no se vuelve a importar porque en fogarr ya no está, por decisión de alguien (07, apartado 8.3):
// cuentas y hogares borrados, hogares a la espera de borrarse y gastos personales pasados a un hogar
// compartido. Puro. Basta con los identificadores que guardan todas las versiones de la herramienta: se
// importó y ya no está.
import type { SourceSnapshot, TargetFacts } from "./types";

export interface Exclusions {
  /** Cuentas borradas en fogarr (RF-NUC-17), por su id de killbill. */
  users: ReadonlySet<string>;
  /** Hogares borrados en fogarr (RF-NUC-28), con el personal de cada cuenta borrada. */
  deletedHouseholds: ReadonlySet<string>;
  /** Hogares cerrados que aún se pueden recuperar: se dejan como están y se retoman si vuelven. */
  closingHouseholds: ReadonlySet<string>;
  /** Hogares que aún no están en fogarr y en los que solo queda gente que borró aquí su cuenta: nadie podría abrirlos. */
  orphanHouseholds: ReadonlySet<string>;
  /** `<hogar personal>|<gasto>` pasados a un hogar compartido en fogarr (RF-GAS-08). */
  movedExpenses: ReadonlySet<string>;
  /** Los de una serie: su `occurrenceKey` → el gasto que se pasó. Si lo había creado fogarr, el de killbill es otro. */
  movedOccurrences: ReadonlyMap<string, string>;
  /** Series que ya están en fogarr: la de un gasto trasladado se queda como esté allí. */
  importedSeries: ReadonlySet<string>;
}

export const NO_EXCLUSIONS: Exclusions = { users: new Set(), deletedHouseholds: new Set(), closingHouseholds: new Set(), orphanHouseholds: new Set(), movedExpenses: new Set(), movedOccurrences: new Map(), importedSeries: new Set() };

/** Un gasto de una serie por su fecha programada, que es única. */
export const occurrenceKey = (householdId: string, seriesId: string | null, date: string | null): string => `${householdId}|${seriesId}|${date}`;

/** Nombre de la ficha nueva de quien borró su cuenta: el mismo que pone fogarr al anonimizar (`core.member.former`). */
export const FORMER_MEMBER = "Antiguo miembro";

export function exclusionsOf(snapshot: Pick<SourceSnapshot, "users" | "couples" | "memberships">, facts: Pick<TargetFacts, "previousState" | "existingUsers" | "existingHouseholds" | "closingHouseholds" | "movedExpenses" | "movedOccurrences">): Exclusions {
  const imported = (table: string) => new Set(facts.previousState?.ids[table] ?? []);
  const [importedUsers, importedHouseholds] = [imported("core_user"), imported("core_household")];
  const users = new Set(snapshot.users.map((user) => user.id).filter((id) => importedUsers.has(id) && !facts.existingUsers.has(id)));
  const households = [...snapshot.couples.map((couple) => couple.id), ...snapshot.users.map((user) => `p_${user.id}`)];
  const deletedHouseholds = new Set(households.filter((id) => importedHouseholds.has(id) && !facts.existingHouseholds.has(id)));
  // El personal cae con la cuenta, aunque una importación parcial no lo hubiera traído.
  for (const id of users) deletedHouseholds.add(`p_${id}`);
  const active = new Map<string, string[]>();
  for (const { groupId, userId, status } of snapshot.memberships) if (status === "ACTIVE") active.set(groupId, [...(active.get(groupId) ?? []), userId]);
  const orphanHouseholds = new Set([...active].filter(([id, members]) => !facts.existingHouseholds.has(id) && !deletedHouseholds.has(id) && members.every((userId) => users.has(userId))).map(([id]) => id));
  return { users, deletedHouseholds, orphanHouseholds, closingHouseholds: new Set(facts.closingHouseholds), movedExpenses: facts.movedExpenses, movedOccurrences: facts.movedOccurrences, importedSeries: imported("expenses_recurring_series") };
}
