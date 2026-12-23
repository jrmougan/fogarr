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
 * Saldos PROYECTADOS sobre los que se calcula el plan (RF-GAS-19 CA2). Solo cuenta mientras hay pagos por
 * confirmar a favor de un miembro con tutores: si al confirmarlos quedara debiendo, el plan ya lo pone a
 * nombre de ellos. Lo que de verdad debe se pasa en el libro (`debtTransfers`). Conserva la suma y el orden.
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

/** Deuda que cambia de manos entre un miembro y UN tutor. Positivo: el tutor la asume; negativo: se le devuelve. */
export interface GuardianTransfer {
  dependentMemberId: string;
  guardianMemberId: string;
  amountCents: number;
}

/**
 * Lo que los tutores de un miembro asumen AHORA (RF-GAS-19 CA4): lo que debe en el libro, menos lo que ya
 * ha declarado pagar y está por confirmar, a partes iguales. Sin deuda, nada. Un saldo a favor no se toca.
 */
export function debtTransfers(dependent: { memberId: string; balanceCents: number; pendingOutCents: number }, guardianIds: readonly string[]): GuardianTransfer[] {
  const debt = -(dependent.balanceCents + dependent.pendingOutCents);
  if (debt <= 0 || guardianIds.length === 0) return [];
  return chargeAmong(debt, guardianIds)
    .map((amountCents, index) => ({ dependentMemberId: dependent.memberId, guardianMemberId: guardianIds[index] as string, amountCents }))
    .filter((transfer) => transfer.amountCents > 0);
}

/**
 * Lo que se devuelve a los tutores al corregir o borrar un gasto anterior a ellos. `releasedCents` es cuánto baja
 * la parte que el miembro tenía a su cargo en ese gasto; `balanceCents`, su saldo ya con el cambio. Se devuelve
 * lo que le ha quedado a favor por esa bajada, sin pasar de lo asumido: así nadie le debe a él una deuda
 * que nunca pagó. Se reparte en proporción a lo que asumió cada tutor, también quien ya no lo es.
 */
export function returnedTransfers(
  dependent: { memberId: string; balanceCents: number },
  releasedCents: number,
  assumed: ReadonlyArray<{ guardianMemberId: string; amountCents: number }>,
): GuardianTransfer[] {
  const own = assumed.filter((item) => item.amountCents > 0);
  const total = own.reduce((sum, item) => sum + item.amountCents, 0);
  const cents = Math.min(releasedCents, dependent.balanceCents, total);
  if (cents <= 0) return [];
  return allocate(cents, own.map((item) => item.amountCents))
    .map((amountCents, index) => ({ dependentMemberId: dependent.memberId, guardianMemberId: own[index]?.guardianMemberId as string, amountCents: -amountCents }))
    .filter((transfer) => transfer.amountCents !== 0);
}

export const guardianTransferDedupeKey = (transferId: string): string => `guardian-transfer:${transferId}`;

/** Asiento de un traspaso: el miembro deja de deber lo que pasa a deber su tutor. */
export function guardianTransferEntries(transfer: GuardianTransfer): Array<{ memberId: string; amountCents: number }> {
  if (!Number.isSafeInteger(transfer.amountCents) || transfer.amountCents === 0 || transfer.dependentMemberId === transfer.guardianMemberId) {
    throw new RangeError("Un traspaso es un entero de céntimos distinto de cero entre dos miembros");
  }
  return [
    { memberId: transfer.dependentMemberId, amountCents: transfer.amountCents },
    { memberId: transfer.guardianMemberId, amountCents: -transfer.amountCents },
  ];
}
