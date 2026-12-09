// Liquidaciones (docs/spec/02-gastos.md, apartado 3.5 y anexos A.5 y A.6): estados, quién
// puede hacer qué, asiento de un pago y saldos proyectados. Funciones puras: el servidor las
// usa para decidir y para escribir el libro mayor; los clientes solo pintan lo que la API
// devuelve (`can`).
import { sumCents } from "@fogarr/core/lib/money";
import { assertBalanced, LedgerError, type LedgerEntry } from "./ledger";

export const SETTLEMENT_STATUSES = ["PENDING", "CONFIRMED", "REJECTED", "CANCELLED", "VOIDED"] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

export const SETTLEMENT_METHODS = ["CASH", "BIZUM", "TRANSFER", "OTHER"] as const;
export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

/** Método con el que nace un pago si no se indica (apartado 4.2). */
export const DEFAULT_SETTLEMENT_METHOD: SettlementMethod = "CASH";

export const SETTLEMENT_NOTE_MAX = 500;

/**
 * Transiciones admitidas (RF-GAS-38 a RF-GAS-40). `REJECTED`, `CANCELLED` y `VOIDED` son
 * finales; una confirmada solo se puede anular.
 */
export const SETTLEMENT_TRANSITIONS: Readonly<Record<SettlementStatus, readonly SettlementStatus[]>> = {
  PENDING: ["CONFIRMED", "REJECTED", "CANCELLED"],
  CONFIRMED: ["VOIDED"],
  REJECTED: [],
  CANCELLED: [],
  VOIDED: [],
};

export function canTransition(from: SettlementStatus, to: SettlementStatus): boolean {
  return SETTLEMENT_TRANSITIONS[from].includes(to);
}

/** Solo las confirmadas mueven el saldo (RF-GAS-38 CA4). */
export function affectsBalance(status: SettlementStatus): boolean {
  return status === "CONFIRMED";
}

/** Lo que las reglas necesitan saber de quien actúa. */
export interface SettlementActor {
  memberId: string;
  /** Tiene `expenses.settlement.manage` (`ADMIN` o más). */
  canManage: boolean;
}

/** Lo que las reglas necesitan saber del receptor: ¿puede confirmar por sí mismo? */
export interface SettlementParty {
  hasAccount: boolean;
  active: boolean;
}

/** Un miembro sin cuenta o un ex miembro no pueden actuar: otro lo hace en su nombre (RF-GAS-41). */
export function canActAlone(party: SettlementParty): boolean {
  return party.hasAccount && party.active;
}

/**
 * ¿Quién puede declarar un pago entre `from` y `to`? El deudor o el receptor, los propios;
 * entre terceros hace falta `expenses.settlement.manage` (apartado 5.3).
 */
export function canCreateSettlement(actor: SettlementActor, parties: { fromMemberId: string; toMemberId: string }): boolean {
  return actor.memberId === parties.fromMemberId || actor.memberId === parties.toMemberId || actor.canManage;
}

/**
 * Estado con el que nace un pago (RF-GAS-37 y RF-GAS-41):
 *  - lo registra el receptor («Me han pagado») → `CONFIRMED`;
 *  - lo registra un administrador entre otros dos miembros y el receptor no puede actuar
 *    (sin cuenta o ex miembro) → `CONFIRMED`;
 *  - en cualquier otro caso → `PENDING`, hasta que el receptor (o un administrador en su
 *    nombre) confirme. También cuando el deudor es el propio administrador: declarar y
 *    confirmar su propio pago son dos pasos.
 */
export function initialSettlementStatus(actor: SettlementActor, parties: { fromMemberId: string; toMemberId: string; receiver: SettlementParty }): SettlementStatus {
  if (actor.memberId === parties.toMemberId) return "CONFIRMED";
  if (actor.canManage && actor.memberId !== parties.fromMemberId && !canActAlone(parties.receiver)) return "CONFIRMED";
  return "PENDING";
}

export interface SettlementFacts {
  status: SettlementStatus;
  fromMemberId: string;
  toMemberId: string;
  createdByMemberId: string | null;
  receiver: SettlementParty;
}

export interface SettlementCapabilities {
  /** Cambiar importe, fecha, método o nota de una pendiente (RF-GAS-39). */
  update: boolean;
  cancel: boolean;
  confirm: boolean;
  reject: boolean;
  /** Anular una confirmada (RF-GAS-40). */
  void: boolean;
}

/**
 * Qué puede hacer `actor` con una liquidación, según su estado y su papel:
 *  - confirmar o rechazar una pendiente: el receptor; un administrador solo si el receptor
 *    no puede actuar (RF-GAS-38, RF-GAS-41);
 *  - editar o cancelar una pendiente: el deudor, quien la registró o un administrador; el
 *    receptor no la edita (RF-GAS-39);
 *  - anular una confirmada: el receptor o un administrador (RF-GAS-40).
 */
export function settlementCapabilities(actor: SettlementActor, settlement: SettlementFacts): SettlementCapabilities {
  const pending = settlement.status === "PENDING";
  const isReceiver = actor.memberId === settlement.toMemberId;
  const resolves = isReceiver || (actor.canManage && !canActAlone(settlement.receiver));
  const edits = actor.memberId === settlement.fromMemberId || actor.memberId === settlement.createdByMemberId || actor.canManage;
  return {
    update: pending && edits,
    cancel: pending && edits,
    confirm: pending && resolves,
    reject: pending && resolves,
    void: settlement.status === "CONFIRMED" && (isReceiver || actor.canManage),
  };
}

/** Claves de deduplicación de los asientos de una liquidación (RF-GAS-34 CA3). */
export function settlementDedupeKey(settlementId: string, kind: "confirm" | "void"): string {
  return `settlement:${settlementId}:${kind}`;
}

/**
 * Entradas del asiento de un pago (anexo A.5): al confirmar, deudor `+importe` y receptor
 * `−importe` (el deudor debe menos; al receptor le deben menos). La anulación es lo inverso.
 */
export function settlementLedgerEntries(settlement: { fromMemberId: string; toMemberId: string; amountCents: number }, kind: "confirm" | "void"): LedgerEntry[] {
  if (settlement.fromMemberId === settlement.toMemberId) throw new LedgerError("Deudor y receptor son la misma persona");
  if (!Number.isSafeInteger(settlement.amountCents) || settlement.amountCents <= 0) throw new LedgerError("El importe de un pago es un entero de céntimos mayor que cero");
  const sign = kind === "confirm" ? 1 : -1;
  const entries = [
    { memberId: settlement.fromMemberId, amountCents: sign * settlement.amountCents },
    { memberId: settlement.toMemberId, amountCents: -sign * settlement.amountCents },
  ];
  assertBalanced(entries);
  return entries;
}

export interface PendingTotals {
  /** Pagos que ha declarado y siguen pendientes de confirmar. */
  pendingOutCents: number;
  /** Pagos que le han declarado y siguen pendientes de confirmar. */
  pendingInCents: number;
}

/** Suma, por miembro, de lo que ha declarado y de lo que le han declarado y sigue pendiente (RF-GAS-35 CA4). */
export function pendingTotals(pending: ReadonlyArray<{ fromMemberId: string; toMemberId: string; amountCents: number }>): Map<string, PendingTotals> {
  const totals = new Map<string, PendingTotals>();
  const of = (memberId: string) => {
    let entry = totals.get(memberId);
    if (!entry) totals.set(memberId, (entry = { pendingOutCents: 0, pendingInCents: 0 }));
    return entry;
  };
  for (const settlement of pending) {
    const from = of(settlement.fromMemberId);
    from.pendingOutCents = sumCents([from.pendingOutCents, settlement.amountCents]);
    const to = of(settlement.toMemberId);
    to.pendingInCents = sumCents([to.pendingInCents, settlement.amountCents]);
  }
  return totals;
}

/**
 * Saldo proyectado (anexo A.6): el saldo como quedaría si se confirmaran los pagos
 * pendientes. `saldo + Σ pendientes que ha declarado − Σ pendientes que va a recibir`.
 * Si los saldos suman cero, los proyectados también.
 */
export function projectedBalance(balanceCents: number, pending: PendingTotals | undefined): number {
  return sumCents([balanceCents, pending?.pendingOutCents ?? 0, -(pending?.pendingInCents ?? 0)]);
}
