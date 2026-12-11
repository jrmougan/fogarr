// Reparto de un gasto (docs/spec/02-gastos.md, RF-GAS-11 a RF-GAS-17 y anexo A.1 a A.4).
// ÚNICA implementación: la usan el servidor al guardar y los clientes para la vista previa.
// Todo en céntimos enteros; toda división pasa por `allocate` (mayor resto).
import { allocate, sumCents } from "@fogarr/core/lib/money";
import type { ExpenseSplitStrategy, SupportedSplitStrategy } from "./types";

/** 100 % en puntos básicos (RF-GAS-13). */
export const PERCENT_TOTAL = 10_000;
/** Peso máximo de un participante en `SHARES`: de sobra para un hogar y sin riesgo de desbordar. */
export const MAX_SHARES = 1_000;
/** Importe máximo de un gasto, en céntimos (RF-GAS-01). */
export const MAX_AMOUNT_CENTS = 99_999_999;

export type SplitErrorCode =
  /** `CUSTOM`: los importes no suman el total (RF-GAS-12 CA1). */
  | "SPLIT_SUM_MISMATCH"
  /** `PERCENT`: los porcentajes no suman 10000 (RF-GAS-13 CA1). */
  | "SPLIT_PERCENT_MISMATCH"
  /** Un participante no es miembro activo del hogar (RF-GAS-12 CA3). */
  | "SPLIT_MEMBER_INVALID"
  /** Forma no válida: sin participantes, repetidos, valores negativos o no enteros, beneficiario ausente… */
  | "SPLIT_INVALID"
  /** No se puede reaplicar el reparto guardado: hay que enviar uno (RF-GAS-17 CA2). */
  | "SPLIT_REQUIRED"
  /** `ITEMIZED`: con ese desglose alguna parte saldría negativa (RF-GAS-27 CA3). */
  | "SPLIT_NEGATIVE"
  /** Desglose con forma no válida: demasiadas líneas, cantidades o importes imposibles… (RF-GAS-25). */
  | "RECEIPT_LINES_INVALID"
  /** Una línea está asignada a quien no participa en el gasto (RF-GAS-26 CA4). */
  | "RECEIPT_ASSIGNEE_INVALID";

/** Error de reparto. `data` nunca lleva nombres: solo identificadores e importes del propio cálculo. */
export class SplitError extends Error {
  readonly code: SplitErrorCode;
  readonly data: Record<string, number | string> | undefined;

  constructor(code: SplitErrorCode, message: string, data?: Record<string, number | string>) {
    super(message);
    this.name = "SplitError";
    this.code = code;
    this.data = data;
  }
}

export interface SplitParticipantInput {
  memberId: string;
  /** Céntimos (`CUSTOM`), puntos básicos (`PERCENT`) o peso (`SHARES`). Sin valor en el resto. */
  value?: number | undefined;
}

export interface SplitInput {
  strategy: SupportedSplitStrategy;
  participants: readonly SplitParticipantInput[];
}

/**
 * Una parte calculada. `inputValue` conserva lo introducido: puntos básicos en `PERCENT`, peso
 * en `SHARES` y céntimos tecleados en `CUSTOM` (base de su reescalado, RF-GAS-17); nulo en el
 * resto. En `CUSTOM` puede diferir de `amountCents` tras un recálculo.
 */
export interface SplitPart {
  memberId: string;
  amountCents: number;
  inputValue: number | null;
}

function assertAmount(amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
    throw new RangeError("El importe debe ser un entero de céntimos entre 1 y 99 999 999");
  }
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Ordena los participantes por el ORDEN CANÓNICO del hogar (`joinedAt` y, a igualdad,
 * `memberId` ascendentes; RF-GAS-16) y comprueba que todos están en él y no se repiten.
 * `canonicalOrder` son los miembros que pueden participar, ya ordenados.
 */
function inCanonicalOrder(participants: readonly SplitParticipantInput[], canonicalOrder: readonly string[]): SplitParticipantInput[] {
  if (participants.length === 0) throw new SplitError("SPLIT_INVALID", "Hace falta al menos un participante");
  const position = new Map(canonicalOrder.map((memberId, index) => [memberId, index]));
  const seen = new Set<string>();
  for (const participant of participants) {
    if (seen.has(participant.memberId)) throw new SplitError("SPLIT_INVALID", "Hay participantes repetidos");
    seen.add(participant.memberId);
    if (!position.has(participant.memberId)) throw new SplitError("SPLIT_MEMBER_INVALID", "Un participante no es miembro activo del hogar");
  }
  return [...participants].sort((a, b) => (position.get(a.memberId) ?? 0) - (position.get(b.memberId) ?? 0));
}

function valuesOf(participants: readonly SplitParticipantInput[], minimum: number, maximum: number): number[] {
  return participants.map((participant) => {
    const { value } = participant;
    if (!isCount(value) || value < minimum || value > maximum) {
      throw new SplitError("SPLIT_INVALID", "Cada participante necesita un valor entero dentro de sus límites");
    }
    return value;
  });
}

/**
 * Calcula las partes de un gasto. El resultado va en orden canónico, suma exactamente
 * `amountCents` y no depende del orden en que lleguen los participantes ni de quién paga.
 *
 *   EQUAL(total, P)      = allocate(total, [1…1])
 *   SHARES(total, P, w)  = allocate(total, w)
 *   PERCENT(total, P, p) = allocate(total, p)          Σp = 10000
 *   CUSTOM(total, P, v)  = v                           exige Σv = total; guarda v
 *   EXCLUSIVE(total, b)  = { b: total }
 */
export function computeSplit(amountCents: number, split: SplitInput, canonicalOrder: readonly string[]): SplitPart[] {
  assertAmount(amountCents);
  const participants = inCanonicalOrder(split.participants, canonicalOrder);
  const withAmounts = (amounts: readonly number[], keepInput: readonly number[] | null): SplitPart[] =>
    participants.map((participant, index) => ({
      memberId: participant.memberId,
      amountCents: amounts[index] ?? 0,
      inputValue: keepInput ? (keepInput[index] ?? null) : null,
    }));

  switch (split.strategy) {
    case "EQUAL":
      return withAmounts(allocate(amountCents, participants.map(() => 1)), null);
    case "SHARES": {
      const weights = valuesOf(participants, 1, MAX_SHARES);
      return withAmounts(allocate(amountCents, weights), weights);
    }
    case "PERCENT": {
      const points = valuesOf(participants, 0, PERCENT_TOTAL);
      const total = sumCents(points);
      if (total !== PERCENT_TOTAL) {
        throw new SplitError("SPLIT_PERCENT_MISMATCH", "Los porcentajes deben sumar 100", { differencePoints: PERCENT_TOTAL - total });
      }
      return withAmounts(allocate(amountCents, points), points);
    }
    case "CUSTOM": {
      const amounts = valuesOf(participants, 0, MAX_AMOUNT_CENTS);
      const total = sumCents(amounts);
      if (total !== amountCents) {
        // Positivo: faltan céntimos por repartir. Negativo: se han repartido de más.
        throw new SplitError("SPLIT_SUM_MISMATCH", "Los importes no suman el total", { differenceCents: amountCents - total });
      }
      // Lo tecleado se guarda: es la base de todo reescalado posterior (RF-GAS-17).
      return withAmounts(amounts, amounts);
    }
    case "EXCLUSIVE": {
      if (participants.length !== 1) throw new SplitError("SPLIT_INVALID", "«Favor para alguien» necesita exactamente un beneficiario");
      return withAmounts([amountCents], null);
    }
    default:
      throw new SplitError("SPLIT_INVALID", "Estrategia de reparto no admitida");
  }
}

/** Una parte ya guardada, tal como la necesita el recálculo. */
export interface StoredSplitPart {
  memberId: string;
  amountCents: number;
  inputValue: number | null;
  /** ¿Sigue siendo miembro activo del hogar? */
  active: boolean;
}

/**
 * Reaplica la estrategia guardada a un importe nuevo (RF-GAS-17), sin que el cliente envíe
 * reparto. `stored` llega en orden canónico. Los participantes son LOS MISMOS, sigan o no en
 * el hogar: un gasto no se recalcula porque alguien entre o salga (CA3).
 *
 *  - `EQUAL`: partes iguales entre los mismos.
 *  - `PERCENT` y `SHARES`: con los valores guardados.
 *  - `EXCLUSIVE`: al mismo beneficiario; si ya no es miembro activo, `SPLIT_REQUIRED` (CA2).
 *  - `CUSTOM`: reescalado proporcional (anexo A.4) desde LO TECLEADO (`inputValue`), que se
 *    conserva: recalcular A → B → A devuelve exactamente el reparto de origen. Un gasto
 *    guardado sin ese valor (anterior a la revisión 24 o importado) reescala desde sus partes,
 *    que pasan a ser su valor tecleado; si suman 0, a partes iguales, y esas partes iguales
 *    quedan como tecleadas.
 *  - Cualquier otra (una desconocida): `SPLIT_REQUIRED`. `ITEMIZED` se reaplica desde las
 *    líneas guardadas con `recalculateExpenseSplit` (`./receipt`), que es quien conoce el desglose.
 */
export function recalculateSplit(amountCents: number, strategy: ExpenseSplitStrategy | string, stored: readonly StoredSplitPart[]): SplitPart[] {
  assertAmount(amountCents);
  if (stored.length === 0) throw new SplitError("SPLIT_REQUIRED", "El gasto no tiene reparto guardado");
  const equal = () => allocate(amountCents, stored.map(() => 1));
  const withAmounts = (amounts: readonly number[]): SplitPart[] =>
    stored.map((part, index) => ({ memberId: part.memberId, amountCents: amounts[index] ?? 0, inputValue: part.inputValue }));

  switch (strategy) {
    case "EQUAL":
      return withAmounts(equal());
    case "SHARES":
    case "PERCENT": {
      const weights = stored.map((part) => part.inputValue);
      if (!weights.every((weight): weight is number => isCount(weight)) || sumCents(weights) === 0) {
        throw new SplitError("SPLIT_REQUIRED", "El reparto guardado no conserva sus valores");
      }
      return withAmounts(allocate(amountCents, weights));
    }
    case "EXCLUSIVE": {
      const beneficiary = stored.length === 1 ? stored[0] : undefined;
      if (!beneficiary?.active) throw new SplitError("SPLIT_REQUIRED", "El beneficiario ya no es miembro activo: elige un reparto");
      return withAmounts([amountCents]);
    }
    case "CUSTOM": {
      const typed = stored.map((part) => part.inputValue);
      const hasTyped = typed.every((value): value is number => isCount(value)) && sumCents(typed) > 0;
      const base = hasTyped ? typed : stored.map((part) => part.amountCents);
      const allZero = sumCents(base) === 0;
      const amounts = allZero ? equal() : allocate(amountCents, base);
      const kept = allZero ? amounts : base;
      return stored.map((part, index) => ({ memberId: part.memberId, amountCents: amounts[index] ?? 0, inputValue: kept[index] ?? null }));
    }
    default:
      throw new SplitError("SPLIT_REQUIRED", "Esta estrategia no se puede reaplicar: elige un reparto");
  }
}

/** Perfil de reparto de un miembro activo (RF-GAS-18), en orden canónico. */
export interface SplitProfile {
  memberId: string;
  includeInDefaultSplit: boolean;
  defaultShares: number;
}

/**
 * Reparto predeterminado del hogar (RF-GAS-20): `EQUAL` o `SHARES` sobre los miembros
 * marcados «incluir en el reparto por defecto», con el peso de su perfil. Si no hay
 * ninguno, no se inventa uno: `SPLIT_REQUIRED` obliga a elegir participantes.
 */
export function defaultSplit(strategy: "EQUAL" | "SHARES", profiles: readonly SplitProfile[]): SplitInput {
  const included = profiles.filter((profile) => profile.includeInDefaultSplit);
  if (included.length === 0) throw new SplitError("SPLIT_REQUIRED", "Ningún miembro entra en el reparto por defecto: elige participantes");
  if (strategy === "SHARES") {
    return { strategy, participants: included.map((profile) => ({ memberId: profile.memberId, value: profile.defaultShares })) };
  }
  return { strategy: "EQUAL", participants: included.map((profile) => ({ memberId: profile.memberId })) };
}

/**
 * Reparto `EQUAL` sobre participantes YA en orden canónico. Lo conserva la migración desde
 * killbill para materializar gastos sin partes (anexo C).
 */
export function splitEqually(amountCents: number, memberIds: readonly string[]): Array<{ memberId: string; amountCents: number }> {
  if (amountCents <= 0) throw new RangeError("splitEqually: el importe debe ser mayor que 0");
  if (memberIds.length === 0) throw new RangeError("splitEqually: hace falta al menos un participante");
  if (new Set(memberIds).size !== memberIds.length) {
    throw new RangeError("splitEqually: hay participantes repetidos");
  }
  const parts = allocate(amountCents, memberIds.map(() => 1));
  return memberIds.map((memberId, index) => ({ memberId, amountCents: parts[index] ?? 0 }));
}

/** Miembro con lo necesario para ordenarlo. */
export interface OrderableMember {
  id: string;
  /** Instante ISO 8601 o `Date`. */
  joinedAt: string | Date;
}

/** Orden canónico de miembros (RF-GAS-16): `joinedAt` ascendente y, a igualdad, `id` ascendente. */
export function canonicalMemberOrder<T extends OrderableMember>(members: readonly T[]): T[] {
  const time = (member: T) => (member.joinedAt instanceof Date ? member.joinedAt.getTime() : Date.parse(member.joinedAt));
  return [...members].sort((a, b) => time(a) - time(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
