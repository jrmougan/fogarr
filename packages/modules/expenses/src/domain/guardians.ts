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
 * nombre de ellos. Lo que de verdad debe se pasa en el libro (`openDebt`). Conserva la suma y el orden.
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

/** Lo que un gasto le cuesta a un miembro que responde de su parte: lo que esta pase de lo que él pagó. */
export function costOf(contributionCents: number): number {
  return Math.max(0, -contributionCents);
}

/** Una fila de traspaso tal como está guardada. */
export interface StoredTransfer {
  /** Deuda asumida de la que forma parte: todos sus traspasos la comparten. */
  debtId: string;
  /** El gasto o el pago por el que se asumió; nulo, ninguno en concreto. Es el mismo en toda la deuda. */
  cause: string | null;
  /** Lo que su causa aportaba al saldo del miembro cuando se asumió (negativo: le costaba); sin causa, 0. El mismo en toda la deuda. */
  contributionCents: number;
  /** Es de los que la abrieron: dice cuánto asumió cada tutor al principio. */
  opens: boolean;
  guardianMemberId: string;
  amountCents: number;
}

/** Una deuda asumida: quién la asumió y en qué proporción, y cuánto queda de ella tras las devoluciones. */
interface AssumedDebt {
  debtId: string;
  cause: string | null;
  contributionCents: number;
  opened: Array<{ guardianMemberId: string; amountCents: number }>;
  current: Map<string, number>;
}

const total = (values: Iterable<number>): number => [...values].reduce((sum, value) => sum + value, 0);

/** Agrupa las filas por deuda, de la más antigua a la más reciente. `rows` llega en el orden en que se escribió. */
function readDebts(rows: readonly StoredTransfer[]): AssumedDebt[] {
  const debts = new Map<string, AssumedDebt>();
  for (const row of rows) {
    let debt = debts.get(row.debtId);
    if (!debt) debts.set(row.debtId, (debt = { debtId: row.debtId, cause: row.cause, contributionCents: row.contributionCents, opened: [], current: new Map() }));
    if (row.opens) debt.opened.push({ guardianMemberId: row.guardianMemberId, amountCents: row.amountCents });
    debt.current.set(row.guardianMemberId, (debt.current.get(row.guardianMemberId) ?? 0) + row.amountCents);
  }
  return [...debts.values()];
}

/** Lo que un miembro debe al nombrarle tutores: su saldo del libro menos lo que ya ha declarado pagar. */
export function outstandingDebt(dependent: { balanceCents: number; pendingOutCents: number }): number {
  return Math.max(0, -(dependent.balanceCents + dependent.pendingOutCents));
}

/**
 * De qué gastos viene lo que debe (RF-GAS-19 CA4). `owed` son los que le cuestan dinero, del más reciente al más
 * antiguo, con cuánto: sus pagos cubren primero lo más antiguo. Lo que no salga de un gasto va sin él.
 */
export function debtByExpense(debtCents: number, owed: ReadonlyArray<{ expenseId: string; amountCents: number }>): Array<{ expenseId: string | null; amountCents: number }> {
  const result: Array<{ expenseId: string | null; amountCents: number }> = [];
  let left = debtCents;
  for (const { expenseId, amountCents } of owed) {
    const cents = Math.min(left, amountCents);
    if (cents > 0) result.push({ expenseId, amountCents: cents });
    left -= Math.max(0, cents);
  }
  if (left > 0) result.push({ expenseId: null, amountCents: left });
  return result;
}

/** Traspasos que abren una deuda nueva: a partes iguales entre los tutores de ahora. */
export function openDebt(dependentMemberId: string, amountCents: number, guardianIds: readonly string[]): GuardianTransfer[] {
  if (amountCents <= 0 || guardianIds.length === 0) return [];
  return chargeAmong(amountCents, guardianIds)
    .map((cents, index) => ({ dependentMemberId, guardianMemberId: guardianIds[index] as string, amountCents: cents }))
    .filter((transfer) => transfer.amountCents > 0);
}

export interface CauseChange {
  dependentMemberId: string;
  /** Tutores de ahora; vacío si no tiene. */
  guardianIds: readonly string[];
  /** TODOS sus traspasos, de cualquier causa y con cualquier tutor, en el orden en que se escribieron. */
  stored: readonly StoredTransfer[];
  /**
   * Lo que cada causa de `stored` aporta HOY a su saldo, sin contar traspasos (negativo: le cuesta). La que no esté
   * (gasto borrado, pago anulado) vale 0.
   */
  contributions: ReadonlyMap<string, number>;
  /** Su saldo en el libro ya con el cambio y antes de los traspasos nuevos, y lo que tiene declarado por confirmar. */
  balanceCents: number;
  pendingOutCents: number;
  /**
   * Todo lo que ha podido deber, ya con el cambio: Σ `costOf` de sus gastos, más los pagos confirmados que ha
   * cobrado. Lo asumido no puede pasar de aquí.
   */
  obligationsCents: number;
}

export interface CauseTransfers {
  /** Cambios en deudas ya asumidas: devoluciones, o volver a asumir lo devuelto. */
  adjusted: Array<GuardianTransfer & { debtId: string }>;
  /** Lo que se asume de nuevo, como una deuda más de esta causa. Vacío, nada. */
  opened: GuardianTransfer[];
}

/**
 * Cuánto queda de cada deuda de UNA causa que hoy aporta `contributionCents`. Cada céntimo asumido ocupa un tramo
 * de lo que la causa cuesta, desde lo que costaba al asumirlo hacia abajo, y deja de contar cuando cuesta
 * menos. Los tramos no se pisan: la deuda más reciente elige primero y la anterior rellena los huecos, así que
 * al abaratarse se devuelve primero lo último y cada céntimo de rebaja se descuenta una sola vez.
 */
function remaining(debts: readonly AssumedDebt[], contributionCents: number): Map<AssumedDebt, number> {
  const taken: Array<{ from: number; to: number }> = [];
  const result = new Map<AssumedDebt, number>();
  for (const debt of [...debts].reverse()) {
    let left = total(debt.opened.map((item) => item.amountCents));
    let from = debt.contributionCents;
    let counted = 0;
    const own: typeof taken = [];
    for (const busy of [...taken, { from: Infinity, to: Infinity }]) {
      if (left === 0) break;
      const cents = Math.min(left, Math.max(0, busy.from - from));
      if (cents > 0) {
        own.push({ from, to: from + cents });
        counted += Math.max(0, from + cents - Math.max(from, contributionCents));
        left -= cents;
      }
      from = Math.max(from, busy.to);
    }
    taken.push(...own);
    taken.sort((a, b) => a.from - b.from);
    result.set(debt, counted);
  }
  return result;
}

/**
 * Qué se traspasa cuando cambia, se borra o se anula algo que ya contaba (RF-GAS-19 CA4).
 *
 *  1. Cada deuda asumida se ajusta a lo que su causa cuesta AHORA: baja un céntimo por cada
 *     céntimo que cueste menos que cuando se asumió, y nunca pasa de lo que se asumió (`remaining`). No depende de los
 *     pasos intermedios: corregir algo y deshacer la corrección deja los mismos saldos, con los mismos tutores.
 *  2. Lo que aun así deba el miembro, tras gastar lo que tenga a favor, lo asumen sus tutores de ahora. En un
 *     gasto NUEVO no es así: su parte nace cargada a ellos entera (`chargesFor`).
 *  3. Lo asumido, por todas las causas, no pasa de lo que ha podido deber: el resto se devuelve, empezando por
 *     lo último. Equivale a que nunca se le deba más de lo que él ha puesto.
 *
 * Un traspaso es siempre entre él y sus tutores: a nadie más le cambia el saldo.
 */
export function transfersForChange(change: CauseChange): CauseTransfers {
  const { dependentMemberId, guardianIds, contributions, balanceCents, pendingOutCents } = change;
  const debts = readDebts(change.stored);
  const target = new Map(debts.map((debt) => [debt, total(debt.current.values())] as const));
  for (const cause of new Set(debts.flatMap((debt) => debt.cause ?? []))) {
    for (const [debt, cents] of remaining(debts.filter((item) => item.cause === cause), contributions.get(cause) ?? 0)) target.set(debt, cents);
  }
  const assumedNow = () => total(target.values());
  const before = total(debts.map((debt) => total(debt.current.values())));
  const opened = openDebt(dependentMemberId, outstandingDebt({ balanceCents: balanceCents + assumedNow() - before, pendingOutCents }), guardianIds);

  let excess = assumedNow() + total(opened.map((transfer) => transfer.amountCents)) - change.obligationsCents;
  for (const debt of [...debts].reverse()) {
    const cents = Math.min(excess, target.get(debt) ?? 0);
    if (cents <= 0) continue;
    target.set(debt, (target.get(debt) ?? 0) - cents);
    excess -= cents;
  }

  // El reparto entre tutores depende solo de cuánto queda de la deuda, en la proporción con que se asumió.
  const adjusted = debts.flatMap((debt) => {
    const cents = target.get(debt) ?? 0;
    if (cents === total(debt.current.values())) return [];
    const amounts = cents === 0 ? debt.opened.map(() => 0) : allocate(cents, debt.opened.map((item) => item.amountCents));
    return debt.opened
      .map(({ guardianMemberId }, index) => ({ debtId: debt.debtId, dependentMemberId, guardianMemberId, amountCents: (amounts[index] ?? 0) - (debt.current.get(guardianMemberId) ?? 0) }))
      .filter((transfer) => transfer.amountCents !== 0);
  });
  return { adjusted, opened };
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
