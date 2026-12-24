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

/** Una fila de traspaso tal como está guardada. Lo que no es el tutor ni el importe es igual en toda la deuda. */
export interface StoredTransfer {
  /** Deuda asumida de la que forma parte. */
  debtId: string;
  /** Es de los que la abrieron: dice cuánto asumió cada tutor al principio. */
  opens: boolean;
  /** El gasto que le cuesta dinero al miembro, o el pago que cobró, del que sale la deuda. */
  supportId: string;
  /** Lo que aportaba a su saldo al asumirla (negativo: le costaba). */
  supportCents: number;
  /** El gasto que él había pagado y que, al cambiar, la dejó sin cubrir; nulo si no fue por eso. */
  triggerId: string | null;
  /** Lo que ese gasto pasó a aportarle entonces, como poco 0; sin él, 0. */
  triggerCents: number;
  guardianMemberId: string;
  amountCents: number;
}

/** Una deuda asumida: quién la asumió y en qué proporción, y cuánto queda de ella tras las devoluciones. */
interface AssumedDebt extends Omit<StoredTransfer, "opens" | "guardianMemberId" | "amountCents"> {
  opened: Array<{ guardianMemberId: string; amountCents: number }>;
  current: Map<string, number>;
}

const total = (values: Iterable<number>): number => [...values].reduce((sum, value) => sum + value, 0);

/** Agrupa las filas por deuda, de la más antigua a la más reciente. `rows` llega en el orden en que se escribió. */
function readDebts(rows: readonly StoredTransfer[]): AssumedDebt[] {
  const debts = new Map<string, AssumedDebt>();
  for (const { opens, guardianMemberId, amountCents, ...origin } of rows) {
    let debt = debts.get(origin.debtId);
    if (!debt) debts.set(origin.debtId, (debt = { ...origin, opened: [], current: new Map() }));
    if (opens) debt.opened.push({ guardianMemberId, amountCents });
    debt.current.set(guardianMemberId, (debt.current.get(guardianMemberId) ?? 0) + amountCents);
  }
  return [...debts.values()];
}

/** Lo que un miembro debe: su saldo del libro menos lo que ya ha declarado pagar. */
export function outstandingDebt(dependent: { balanceCents: number; pendingOutCents: number }): number {
  return Math.max(0, -(dependent.balanceCents + dependent.pendingOutCents));
}

/** Traspasos que abren una deuda nueva: a partes iguales entre los tutores de ahora. */
export function openDebt(dependentMemberId: string, amountCents: number, guardianIds: readonly string[]): GuardianTransfer[] {
  if (amountCents <= 0 || guardianIds.length === 0) return [];
  return chargeAmong(amountCents, guardianIds)
    .map((cents, index) => ({ dependentMemberId, guardianMemberId: guardianIds[index] as string, amountCents: cents }))
    .filter((transfer) => transfer.amountCents > 0);
}

export interface DebtChange {
  dependentMemberId: string;
  /** Tutores de ahora; vacío si no tiene. */
  guardianIds: readonly string[];
  /** TODOS sus traspasos, con cualquier tutor, en el orden en que se escribieron. */
  stored: readonly StoredTransfer[];
  /**
   * Lo que cada gasto y cada pago confirmado que ha cobrado aportan HOY a su saldo, sin contar traspasos
   * (negativo: le cuesta), del más reciente al más antiguo. Lo borrado o anulado no está.
   */
  contributions: ReadonlyMap<string, number>;
  /**
   * Si acaba de cambiar algo de `contributions`. Si no (cambiar de tutores, retirar un pago declarado), lo ya asumido no
   * se mira siquiera: es de quien lo asumió.
   */
  contributionsChanged: boolean;
  /** El gasto que se acaba de editar; nulo en lo demás. */
  editedId: string | null;
  /** Su saldo en el libro ya con el cambio y antes de los traspasos nuevos, y lo que tiene declarado por confirmar. */
  balanceCents: number;
  pendingOutCents: number;
}

export interface DebtTransfers {
  /** Cambios en deudas ya asumidas: devoluciones, o volver a asumir lo devuelto. */
  adjusted: Array<GuardianTransfer & { debtId: string }>;
  /** Deudas que se asumen ahora, cada una con el gasto o el pago del que sale. */
  opened: Array<Pick<StoredTransfer, "supportId" | "supportCents" | "triggerId" | "triggerCents"> & { transfers: GuardianTransfer[] }>;
}

interface Range {
  from: number;
  to: number;
}

/** Los primeros `cents` céntimos libres desde `from`, sin llegar a `limit`. `taken` va ordenado. */
function freeRanges(taken: readonly Range[], from: number, cents: number, limit: number): Range[] {
  const ranges: Range[] = [];
  let left = cents;
  let at = from;
  for (const busy of [...taken, { from: limit, to: limit }]) {
    const size = Math.min(left, Math.min(busy.from, limit) - at);
    if (size > 0) {
      ranges.push({ from: at, to: at + size });
      left -= size;
    }
    at = Math.max(at, busy.to);
  }
  return ranges;
}

/** La parte de `ranges` que queda de `from` en adelante. */
const above = (ranges: readonly Range[], from: number): Range[] => ranges.map((range) => ({ from: Math.max(range.from, from), to: range.to })).filter((range) => range.to > range.from);
const sizeOf = (ranges: readonly Range[]): number => total(ranges.map((range) => range.to - range.from));

/**
 * Cuánto queda de cada deuda. Lo que un gasto aporta al saldo es una recta: por debajo de 0 le cuesta, por encima
 * le da. Cada céntimo asumido ocupa un tramo del coste del gasto que lo sostiene, y vive mientras ese gasto
 * siga costando tanto. Si además nació porque otro gasto dejó de cubrirlo, ocupa también un tramo de lo que ese
 * daba, y deja de vivir cuando lo recupera. Los tramos no se pisan, así que cada céntimo de cambio cuenta una
 * vez. La deuda más antigua elige primero: una nueva se acomoda en lo que queda libre y no altera las demás.
 */
function remainingDebts(debts: readonly AssumedDebt[], contributions: ReadonlyMap<string, number>): { left: Map<AssumedDebt, number>; used: Map<string, number> } {
  const supports = new Map<string, Range[]>();
  const triggers = new Map<string, Range[]>();
  const left = new Map<AssumedDebt, number>();
  const used = new Map<string, number>();
  const occupy = (axis: Map<string, Range[]>, id: string, ranges: Range[]) => axis.set(id, [...(axis.get(id) ?? []), ...ranges].sort((a, b) => a.from - b.from));
  for (const debt of debts) {
    const cents = total(debt.opened.map((item) => item.amountCents));
    const support = freeRanges(supports.get(debt.supportId) ?? [], debt.supportCents, cents, 0);
    let alive = sizeOf(above(support, contributions.get(debt.supportId) ?? 0));
    if (debt.triggerId !== null) {
      // Solo cuenta lo que el gasto que la sostiene mantiene vivo.
      const trigger = freeRanges(triggers.get(debt.triggerId) ?? [], debt.triggerCents, alive, Infinity);
      alive = sizeOf(above(trigger, contributions.get(debt.triggerId) ?? 0));
      occupy(triggers, debt.triggerId, trigger);
    }
    left.set(debt, alive);
    occupy(supports, debt.supportId, support);
    used.set(debt.supportId, (used.get(debt.supportId) ?? 0) + alive);
  }
  return { left, used };
}

/** Lo mismo, sin recalcular nada. */
function currentDebts(debts: readonly AssumedDebt[]): ReturnType<typeof remainingDebts> {
  const left = new Map(debts.map((debt) => [debt, total(debt.current.values())]));
  const used = new Map<string, number>();
  for (const [debt, cents] of left) used.set(debt.supportId, (used.get(debt.supportId) ?? 0) + cents);
  return { left, used };
}

/**
 * Qué se traspasa entre un miembro y sus tutores cuando se los nombran, o cuando cambia, se borra o se anula algo
 * que ya contaba (RF-GAS-19 CA4). Va por cada miembro con tutores, o que los tuvo y le asumieron algo.
 *
 *  1. Lo ya asumido se ajusta a lo que los gastos y pagos aportan AHORA (`remainingDebts`), y vuelve a quien lo
 *     asumió: corregir un gasto y deshacer la corrección deja los mismos saldos, con los mismos tutores. La única
 *     holgura conocida, siempre entre el miembro y sus tutores, pide muchas deudas cruzadas: gastos suyos y cobros
 *     que se tapan unos a otros con cambios de tutores por medio (unas 3 de cada 10 000 ediciones al azar).
 *  2. Lo que aun así deba, tras gastar lo que tenga a favor, lo asumen sus tutores de ahora: por el gasto que se
 *     edita y, si no llega, por los más recientes, porque sus pagos cubren primero lo más antiguo. En un gasto
 *     NUEVO no es así: su parte nace cargada a ellos entera (`chargesFor`).
 *
 * Lo asumido por un gasto nunca pasa de lo que cuesta, así que al miembro no se le debe nunca más de lo que él ha
 * puesto. Un traspaso es siempre entre él y sus tutores: a nadie más le cambia el saldo.
 */
export function transfersForChange(change: DebtChange): DebtTransfers {
  const { dependentMemberId, guardianIds, contributions, editedId, balanceCents, pendingOutCents } = change;
  const debts = readDebts(change.stored);
  const { left, used } = change.contributionsChanged ? remainingDebts(debts, contributions) : currentDebts(debts);

  // El reparto entre tutores depende solo de cuánto queda de la deuda, en la proporción con que se asumió.
  const adjusted = debts.flatMap((debt) => {
    const cents = left.get(debt) ?? 0;
    if (cents === total(debt.current.values())) return [];
    const amounts = cents === 0 ? debt.opened.map(() => 0) : allocate(cents, debt.opened.map((item) => item.amountCents));
    return debt.opened
      .map(({ guardianMemberId }, index) => ({ debtId: debt.debtId, dependentMemberId, guardianMemberId, amountCents: (amounts[index] ?? 0) - (debt.current.get(guardianMemberId) ?? 0) }))
      .filter((transfer) => transfer.amountCents !== 0);
  });

  const opened: DebtTransfers["opened"] = [];
  let owed = outstandingDebt({ balanceCents: balanceCents + total(adjusted.map((transfer) => transfer.amountCents)), pendingOutCents });
  const edited = editedId === null ? [] : [...contributions].filter(([id]) => id === editedId);
  for (const [supportId, supportCents] of [...edited, ...[...contributions].filter(([id]) => id !== editedId)]) {
    const cents = Math.min(owed, costOf(supportCents) - (used.get(supportId) ?? 0));
    const transfers = openDebt(dependentMemberId, cents, guardianIds);
    if (transfers.length === 0) continue;
    const triggerId = supportId === editedId ? null : editedId;
    opened.push({ supportId, supportCents, triggerId, triggerCents: triggerId === null ? 0 : Math.max(0, contributions.get(triggerId) ?? 0), transfers });
    owed -= cents;
  }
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
