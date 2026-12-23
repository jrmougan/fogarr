// Tutores económicos (docs/spec/02-gastos.md, RF-GAS-19). La parte de un miembro sin cuenta con
// tutores sigue siendo consumo SUYO (`splits`, analítica), pero quien responde de ella en el libro
// mayor son sus tutores, a partes iguales. Funciones puras: ÚNICA implementación para el servidor,
// `verify-ledger` y las vistas previas de los clientes.
import { allocate } from "@fogarr/core/lib/money";

/** Tutores máximos de un miembro: de sobra para una familia. */
export const MAX_GUARDIANS = 10;

/** Lo que se carga a UN tutor por la parte de un miembro en un gasto. */
export interface SplitCharge {
  dependentMemberId: string;
  guardianMemberId: string;
  /** >= 0: con una parte de un céntimo y dos tutores, a uno le toca 0. */
  amountCents: number;
}

/** Tutores por miembro, cada lista en orden canónico y no vacía. */
export type Guardianship = ReadonlyMap<string, readonly string[]>;

export interface GuardianMember {
  id: string;
  hasAccount: boolean;
  active: boolean;
}

/** Puede tener tutores: miembro activo y sin cuenta. */
export function canHaveGuardians(member: GuardianMember): boolean {
  return member.active && !member.hasAccount;
}

/** Puede ser tutor: miembro activo y con cuenta. Así nunca hay cadenas de tutores. */
export function canBeGuardian(member: GuardianMember): boolean {
  return member.active && member.hasAccount;
}

/**
 * Tutores que cuentan HOY. De las filas guardadas se ignoran las de quien ya tiene cuenta y los
 * tutores que han salido del hogar; si no queda ninguno, el miembro vuelve a responder de su parte.
 * `members` va en orden canónico, y en ese orden salen los tutores.
 */
export function effectiveGuardians(members: readonly GuardianMember[], rows: ReadonlyArray<{ dependentMemberId: string; guardianMemberId: string }>): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const guardians = members.filter(canBeGuardian);
  for (const dependent of members.filter(canHaveGuardians)) {
    const own = new Set(rows.filter((row) => row.dependentMemberId === dependent.id).map((row) => row.guardianMemberId));
    const ids = guardians.filter((member) => own.has(member.id)).map((member) => member.id);
    if (ids.length > 0) result.set(dependent.id, ids);
  }
  return result;
}

/** Reparte un importe entre los tutores a partes iguales; los céntimos sueltos, a los primeros en orden canónico. */
export function chargeAmong(amountCents: number, guardianIds: readonly string[]): number[] {
  if (guardianIds.length === 0) throw new RangeError("Hace falta al menos un tutor");
  if (amountCents === 0) return guardianIds.map(() => 0);
  return allocate(amountCents, guardianIds.map(() => 1));
}

/** Cargos de un gasto: por cada parte de un miembro con tutores, una fila por tutor. */
export function chargesFor(parts: ReadonlyArray<{ memberId: string; amountCents: number }>, guardians: Guardianship): SplitCharge[] {
  return parts.flatMap((part) => {
    const ids = guardians.get(part.memberId) ?? [];
    if (ids.length === 0) return [];
    const amounts = chargeAmong(part.amountCents, ids);
    return ids.map((guardianMemberId, index) => ({ dependentMemberId: part.memberId, guardianMemberId, amountCents: amounts[index] ?? 0 }));
  });
}

/**
 * Tutores que valen al EDITAR un gasto (RF-GAS-19 CA3): quien ya participaba conserva los que tenía en
 * ese gasto, o ninguno si no los tenía entonces; quien entra ahora, los vigentes. `order` son TODOS los
 * miembros en orden canónico, también los que ya no están.
 */
export function guardiansForEdit(
  stored: { parts: ReadonlyArray<{ memberId: string }>; charges: readonly SplitCharge[] },
  current: Guardianship,
  order: readonly string[],
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const [dependent, ids] of current) result.set(dependent, [...ids]);
  for (const part of stored.parts) {
    const used = new Set(stored.charges.filter((charge) => charge.dependentMemberId === part.memberId).map((charge) => charge.guardianMemberId));
    if (used.size === 0) result.delete(part.memberId);
    else result.set(part.memberId, order.filter((memberId) => used.has(memberId)));
  }
  return result;
}

/**
 * Saldos que se ENSEÑAN y sobre los que se calcula el plan de pagos (RF-GAS-19 CA2): lo que un miembro con tutores deba
 * todavía por gastos anteriores a tenerlos lo ponen ellos a partes iguales, así que nunca sale como
 * deudor. Un saldo a su favor es suyo y no se toca. Conserva la suma y el orden, y no escribe nada en
 * el libro: si se le quitan los tutores, lo que quedara de esa deuda vuelve a ser suyo.
 */
export function balancesForPlan(balances: ReadonlyArray<{ memberId: string; balanceCents: number }>, guardians: Guardianship): Array<{ memberId: string; balanceCents: number }> {
  const next = balances.map((balance) => ({ ...balance }));
  const byId = new Map(next.map((balance) => [balance.memberId, balance]));
  for (const [dependent, ids] of guardians) {
    const own = byId.get(dependent);
    if (!own || own.balanceCents >= 0 || ids.some((id) => !byId.has(id))) continue;
    const amounts = chargeAmong(-own.balanceCents, ids);
    ids.forEach((id, index) => {
      const guardian = byId.get(id);
      if (guardian) guardian.balanceCents -= amounts[index] ?? 0;
    });
    own.balanceCents = 0;
  }
  return next;
}
