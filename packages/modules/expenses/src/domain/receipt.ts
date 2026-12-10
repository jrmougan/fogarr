// Desglose de un ticket y reparto por líneas (docs/spec/02-gastos.md, RF-GAS-25 a RF-GAS-27
// y anexo A.3). ÚNICA implementación: la usan el servidor al guardar y los clientes para la
// vista previa. Todo en céntimos enteros; toda división pasa por `allocate`.
import { allocate, sumCents } from "@fogarr/core/lib/money";
import { computeSplit, MAX_AMOUNT_CENTS, recalculateSplit, SplitError, type SplitPart, type SplitParticipantInput, type StoredSplitPart } from "./splits";
import type { InputSplitStrategy } from "./types";

/** Máximo de líneas de un desglose (apartado 5.4). */
export const MAX_RECEIPT_LINES = 300;
/** Longitud máxima de la descripción de una línea. */
export const LINE_DESCRIPTION_MAX = 200;
/** Cantidad máxima de una línea (Decimal(10,3)). */
const MAX_QUANTITY_MILLI = 9_999_999_999;

/** Cantidad como texto decimal con punto y hasta tres decimales: «1», «0.345», «6». */
const QUANTITY_PATTERN = /^(\d{1,7})(?:\.(\d{1,3}))?$/;

/** Cantidad en milésimas, o `null` si el texto no es una cantidad mayor que cero. */
export function parseQuantity(text: string): number | null {
  const match = QUANTITY_PATTERN.exec(text.trim());
  if (!match) return null;
  const milli = Number(match[1]) * 1000 + Number((match[2] ?? "").padEnd(3, "0"));
  return milli > 0 && milli <= MAX_QUANTITY_MILLI ? milli : null;
}

/** Milésimas → texto canónico, sin ceros sobrantes: 1000 → «1», 345 → «0.345». */
export function formatQuantity(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const fraction = String(milli % 1000).padStart(3, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/**
 * `total = cantidad × precio`, redondeado al céntimo (RF-GAS-25 CA1). La mitad se aleja de
 * cero: 0,5 céntimos → 1 y −0,5 → −1. Con enteros (BigInt): nunca coma flotante.
 */
export function lineTotalCents(quantity: string, unitPriceCents: number): number {
  const milli = parseQuantity(quantity);
  if (milli === null || !Number.isSafeInteger(unitPriceCents)) throw new RangeError("lineTotalCents: cantidad o precio no válidos");
  const product = BigInt(milli) * BigInt(Math.abs(unitPriceCents));
  const rounded = Number((product + 500n) / 1000n);
  return unitPriceCents < 0 && rounded !== 0 ? -rounded : rounded;
}

/** Una línea del desglose tal como la envía el cliente. */
export interface ReceiptLineInput {
  description: string;
  /** Texto decimal; por defecto «1». */
  quantity?: string | undefined;
  unitPriceCents: number;
  /** Con signo: los descuentos son líneas negativas. No se impone `cantidad × precio`. */
  totalCents: number;
  /** Miembros a los que se asigna; vacío o ausente = común a todos los participantes. */
  assigneeMemberIds?: readonly string[] | undefined;
}

/** Una línea validada y normalizada. */
export interface ReceiptLine {
  description: string;
  quantity: string;
  unitPriceCents: number;
  totalCents: number;
  assigneeMemberIds: string[];
}

function isLineAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= MAX_AMOUNT_CENTS;
}

const invalidLines = (message: string, index?: number) => new SplitError("RECEIPT_LINES_INVALID", message, index === undefined ? undefined : { line: index });

/**
 * Valida la forma de un desglose (RF-GAS-25): como mucho 300 líneas; descripción de hasta
 * 200 caracteres; cantidad mayor que cero con tres decimales como mucho; precio y total
 * enteros en céntimos, con signo; asignados sin repetir. Quiénes pueden ser asignados lo
 * comprueba el reparto (`computeExpenseSplit`) o `assertAssigneesParticipate`.
 */
export function validateReceiptLines(lines: readonly ReceiptLineInput[]): ReceiptLine[] {
  if (lines.length > MAX_RECEIPT_LINES) throw invalidLines("El desglose admite como mucho 300 líneas");
  return lines.map((line, index) => {
    const description = line.description.trim();
    if (Array.from(description).length > LINE_DESCRIPTION_MAX) throw invalidLines("La descripción de una línea no puede pasar de 200 caracteres", index);
    const milli = parseQuantity(line.quantity ?? "1");
    if (milli === null) throw invalidLines("La cantidad de una línea debe ser mayor que cero, con tres decimales como mucho", index);
    if (!isLineAmount(line.unitPriceCents) || !isLineAmount(line.totalCents)) throw invalidLines("El precio y el total de una línea deben ser enteros en céntimos", index);
    const assignees = [...(line.assigneeMemberIds ?? [])];
    if (new Set(assignees).size !== assignees.length) throw invalidLines("Una línea tiene asignados repetidos", index);
    return { description, quantity: formatQuantity(milli), unitPriceCents: line.unitPriceCents, totalCents: line.totalCents, assigneeMemberIds: assignees };
  });
}

/** Lo que el reparto necesita de una línea. */
export interface ItemizedLine {
  totalCents: number;
  assigneeMemberIds?: readonly string[] | undefined;
}

export interface ItemizedBreakdown {
  /** Participantes en orden canónico. */
  memberIds: string[];
  /** Subtotal por líneas de cada participante, antes de repartir la diferencia. */
  subtotals: number[];
  /** Suma de las líneas. */
  linesTotalCents: number;
  /** Importe del gasto menos la suma de líneas (impuestos, propina, descuento global, redondeo). */
  differenceCents: number;
  /** Cómo se reparte la diferencia: en proporción a los subtotales, a partes iguales o no hay. */
  proration: "none" | "proportional" | "equal";
  /** Parte final de cada participante; puede haber negativas (el llamante decide si es un error). */
  amounts: number[];
}

/**
 * Una línea solo se asigna a quien PARTICIPA en el gasto (RF-GAS-26 CA4), sea cual sea la
 * estrategia: nunca se anula la asignación en silencio ni se carga a otra persona. La usan el
 * servidor al guardar, la vista previa (`previewSplit`) y la comprobación del borrador
 * (`checkExpenseDraft`). Lanza `RECEIPT_ASSIGNEE_INVALID` con el índice de la primera línea
 * que no cumple.
 */
export function assertAssigneesParticipate(lines: readonly ItemizedLine[], participantIds: Iterable<string>): void {
  const index = firstForeignAssignment(lines, participantIds);
  if (index !== null) throw new SplitError("RECEIPT_ASSIGNEE_INVALID", "Una línea está asignada a quien no participa en el gasto", { line: index });
}

/** Índice de la primera línea asignada a quien no participa, o `null` si todas cumplen. */
export function firstForeignAssignment(lines: readonly ItemizedLine[], participantIds: Iterable<string>): number | null {
  const participants = new Set(participantIds);
  const index = lines.findIndex((line) => (line.assigneeMemberIds ?? []).some((memberId) => !participants.has(memberId)));
  return index === -1 ? null : index;
}

/**
 * Reparto por líneas (anexo A.3), sin lanzar por partes negativas: lo usa la vista previa
 * para enseñar el pie del desglose. Las líneas se AGRUPAN por su conjunto de asignados (sin
 * asignados, o asignadas a todos, = el grupo común P) y se hace un `allocate` por grupo, no
 * por línea: el redondeo no se acumula línea a línea y, sin ninguna asignación, el resultado
 * es idéntico a `EQUAL`.
 *
 *   grupos G = líneas agrupadas por asignados (vacío = P); T[g] = Σ totales de g
 *   diff = total − Σ T
 *   si diff ≠ 0:
 *     si Σ T > 0 y todo T[g] ≥ 0: T += allocate(diff, T)              (prorrateo, RF-GAS-27)
 *     si no, y Σ sub > 0 y todo sub ≥ 0: tras el reparto, parte += allocate(diff, sub)
 *     si no:                       T[P] += diff                         (a partes iguales)
 *   para cada grupo g: parte[g] += allocate(T[g], [1…1] sobre g)
 *
 * `sub` es el subtotal de cada participante: el reparto de los grupos SIN la diferencia.
 *
 * Los grupos van en orden canónico (comparando sus miembros en orden canónico); el céntimo
 * de cada grupo va al primero de sus miembros (RF-GAS-16). `canonicalOrder` son los
 * miembros que pueden participar, en orden canónico. Asignar una línea a quien no es
 * participante es `RECEIPT_ASSIGNEE_INVALID` (RF-GAS-26 CA4).
 */
export function itemizedBreakdown(amountCents: number, lines: readonly ItemizedLine[], participants: readonly SplitParticipantInput[], canonicalOrder: readonly string[]): ItemizedBreakdown {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
    throw new RangeError("El importe debe ser un entero de céntimos entre 1 y 99 999 999");
  }
  if (participants.length === 0) throw new SplitError("SPLIT_INVALID", "Hace falta al menos un participante");
  if (lines.length === 0) throw new SplitError("SPLIT_INVALID", "El reparto por líneas necesita un desglose");
  if (lines.length > MAX_RECEIPT_LINES) throw invalidLines("El desglose admite como mucho 300 líneas");
  const position = new Map(canonicalOrder.map((memberId, index) => [memberId, index]));
  const seen = new Set<string>();
  for (const participant of participants) {
    if (seen.has(participant.memberId)) throw new SplitError("SPLIT_INVALID", "Hay participantes repetidos");
    seen.add(participant.memberId);
    if (!position.has(participant.memberId)) throw new SplitError("SPLIT_MEMBER_INVALID", "Un participante no es miembro activo del hogar");
  }
  const memberIds = participants.map((participant) => participant.memberId).sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
  const indexOf = new Map(memberIds.map((memberId, index) => [memberId, index]));
  const everyone = memberIds.map((_, index) => index);
  const ones = (count: number) => Array.from({ length: count }, () => 1);

  // Grupos por conjunto de asignados (índices de participante en orden canónico).
  const groups = new Map<string, { targets: number[]; totalCents: number }>();
  const commonKey = everyone.join(",");
  lines.forEach((line, lineIndex) => {
    if (!isLineAmount(line.totalCents)) throw invalidLines("El total de una línea debe ser un entero en céntimos", lineIndex);
    const assignees = line.assigneeMemberIds ?? [];
    if (new Set(assignees).size !== assignees.length) throw invalidLines("Una línea tiene asignados repetidos", lineIndex);
    const targets =
      assignees.length === 0
        ? everyone
        : assignees
            .map((memberId) => {
              const index = indexOf.get(memberId);
              if (index === undefined) throw new SplitError("RECEIPT_ASSIGNEE_INVALID", "Una línea está asignada a quien no participa en el gasto", { line: lineIndex });
              return index;
            })
            .sort((a, b) => a - b);
    const key = targets.join(",");
    const group = groups.get(key) ?? { targets, totalCents: 0 };
    group.totalCents += line.totalCents;
    groups.set(key, group);
  });
  const ordered = () => [...groups.values()].sort((a, b) => compareTargets(a.targets, b.targets));

  const subtotals = memberIds.map(() => 0);
  const spread = (into: number[], targets: readonly number[], totalCents: number) => {
    const shares = allocate(totalCents, ones(targets.length));
    targets.forEach((target, index) => {
      into[target] = (into[target] ?? 0) + (shares[index] ?? 0);
    });
  };
  for (const group of ordered()) spread(subtotals, group.targets, group.totalCents);

  const linesTotalCents = sumCents(subtotals);
  const differenceCents = amountCents - linesTotalCents;
  let proration: ItemizedBreakdown["proration"] = "none";
  let amounts = subtotals;
  if (differenceCents !== 0) {
    const list = ordered();
    if (linesTotalCents > 0 && list.every((group) => group.totalCents >= 0)) {
      // Prorrateo entre grupos: en valores exactos es lo mismo que entre participantes.
      proration = "proportional";
      const extra = allocate(differenceCents, list.map((group) => group.totalCents));
      list.forEach((group, index) => {
        group.totalCents += extra[index] ?? 0;
      });
      amounts = memberIds.map(() => 0);
      for (const group of ordered()) spread(amounts, group.targets, group.totalCents);
    } else if (linesTotalCents > 0 && subtotals.every((subtotal) => subtotal >= 0)) {
      // Un grupo negativo (un descuento asignado) no se puede usar de peso, pero los
      // subtotales de cada participante sí: se prorratea entre ellos (RF-GAS-27).
      proration = "proportional";
      const extra = allocate(differenceCents, subtotals);
      amounts = subtotals.map((subtotal, index) => subtotal + (extra[index] ?? 0));
    } else {
      proration = "equal";
      const common = groups.get(commonKey) ?? { targets: everyone, totalCents: 0 };
      common.totalCents += differenceCents;
      groups.set(commonKey, common);
      amounts = memberIds.map(() => 0);
      for (const group of ordered()) spread(amounts, group.targets, group.totalCents);
    }
  }
  return { memberIds, subtotals, linesTotalCents, differenceCents, proration, amounts };
}

/** Orden canónico de grupos: comparando sus miembros uno a uno; el más corto primero si uno contiene al otro. */
function compareTargets(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/**
 * Partes de un gasto repartido por líneas (`ITEMIZED`, RF-GAS-26). Suman exactamente el
 * importe, van en orden canónico y ninguna es negativa: si alguna lo fuese, `SPLIT_NEGATIVE`
 * (RF-GAS-27 CA3).
 */
export function computeItemizedSplit(amountCents: number, lines: readonly ItemizedLine[], participants: readonly SplitParticipantInput[], canonicalOrder: readonly string[]): SplitPart[] {
  const breakdown = itemizedBreakdown(amountCents, lines, participants, canonicalOrder);
  if (breakdown.amounts.some((amount) => amount < 0)) throw new SplitError("SPLIT_NEGATIVE", "Con ese desglose alguna parte saldría negativa");
  return breakdown.memberIds.map((memberId, index) => ({ memberId, amountCents: breakdown.amounts[index] ?? 0, inputValue: null }));
}

/** Total de un grupo de líneas con los mismos asignados. */
export interface LineGroup {
  /** Vacío = común a todos los participantes. En el orden recibido en `order`. */
  memberIds: string[];
  totalCents: number;
  lines: number;
}

/**
 * Resumen «Común / Solo X» del desglose (RF-GAS-06): las líneas agrupadas por a quién están
 * asignadas. Primero el grupo común; después, por número de asignados y por el orden de
 * `order` (el canónico de miembros).
 */
export function groupLinesByAssignees(lines: readonly ItemizedLine[], order: readonly string[] = []): LineGroup[] {
  const position = new Map(order.map((memberId, index) => [memberId, index]));
  const rank = (memberId: string) => position.get(memberId) ?? order.length;
  const groups = new Map<string, LineGroup>();
  for (const line of lines) {
    const memberIds = [...new Set(line.assigneeMemberIds ?? [])].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
    const key = memberIds.join("|");
    const group = groups.get(key) ?? { memberIds, totalCents: 0, lines: 0 };
    group.totalCents += line.totalCents;
    group.lines += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.memberIds.length - b.memberIds.length || rank(a.memberIds[0] ?? "") - rank(b.memberIds[0] ?? ""));
}

/** Reparto tal como lo admite la API: cualquiera de las estrategias de entrada. */
export interface ExpenseSplitInput {
  strategy: InputSplitStrategy;
  participants: readonly SplitParticipantInput[];
}

/**
 * Partes de un gasto con CUALQUIER estrategia de entrada: `ITEMIZED` desde el desglose y el
 * resto con `computeSplit`. Es la función que usan el servidor al guardar y la vista previa
 * de los clientes (RF-GAS-26: un único cálculo). Con cualquier estrategia, una línea
 * asignada a quien no participa es `RECEIPT_ASSIGNEE_INVALID` (RF-GAS-26 CA4).
 */
export function computeExpenseSplit(amountCents: number, split: ExpenseSplitInput, canonicalOrder: readonly string[], lines: readonly ItemizedLine[] = []): SplitPart[] {
  if (split.strategy === "ITEMIZED") return computeItemizedSplit(amountCents, lines, split.participants, canonicalOrder);
  const parts = computeSplit(amountCents, { strategy: split.strategy, participants: split.participants }, canonicalOrder);
  // Las demás estrategias no reparten por el desglose, pero sus asignados deben participar.
  assertAssigneesParticipate(lines, parts.map((part) => part.memberId));
  return parts;
}

/**
 * Reaplica la estrategia guardada a un importe (o a un desglose) nuevo sin que el cliente
 * envíe reparto (RF-GAS-17). `ITEMIZED` se recalcula desde las líneas con LOS MISMOS
 * participantes (`stored`, en orden canónico); sin líneas no hay de dónde: `SPLIT_REQUIRED`.
 */
export function recalculateExpenseSplit(amountCents: number, strategy: string, stored: readonly StoredSplitPart[], lines: readonly ItemizedLine[] = []): SplitPart[] {
  if (strategy !== "ITEMIZED") return recalculateSplit(amountCents, strategy, stored);
  if (stored.length === 0 || lines.length === 0) throw new SplitError("SPLIT_REQUIRED", "El reparto por líneas necesita un desglose: elige un reparto");
  const order = stored.map((part) => part.memberId);
  return computeItemizedSplit(amountCents, lines, order.map((memberId) => ({ memberId })), order);
}
