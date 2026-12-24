// «Tu saldo» (RF-GAS-35 CA4, RF-GAS-56): lo que enseñan el widget de la web, los widgets de la
// aplicación y el inicio de Gastos de la aplicación, y la frase de cada saldo en las pantallas de
// saldos. Puro: recibe la respuesta de `balances.get` tal cual y no recalcula ningún saldo; solo
// elige qué cifras se enseñan juntas y con qué texto. Los textos son claves i18n del módulo con un
// importe en céntimos: cada cliente las traduce y da formato al importe.
import { pendingTotals, type PendingTotals } from "./settlements";
import type { Balances, MemberBalance } from "./types";

/** Un trozo de la frase de un saldo: clave i18n y, si la lleva, el importe (`{amount}`). */
export interface BalancePart {
  key: string;
  amountCents?: number;
}

/** Separador entre los trozos de la frase («Debes 40,00 € · 40,00 € pendientes de confirmación»). */
export const BALANCE_PART_SEPARATOR = " · ";

/** A partir de cuántos miembros en los saldos el widget enseña la lista de todos (RF-GAS-56). */
export const BALANCE_LIST_MIN_MEMBERS = 3;

/** Lo que hace falta de un saldo para su frase. */
export type BalanceFacts = Pick<MemberBalance, "balanceCents" | "pendingOutCents" | "pendingInCents">;

/**
 * Frase de un saldo: el saldo REAL (el del libro, sin lo pendiente) y, junto a él, lo pendiente
 * de confirmar que ha declarado y lo que le han declarado (RF-GAS-35 CA4). `self`: dicho a quien
 * mira («Debes…»); `other`: de otro miembro («Debe…»).
 *
 * `proposed` es la parte de lo pendiente que nadie ha declarado, porque la propuso fogarr al saldar
 * cuentas (`proposedTotals`, RF-GAS-42): se dice aparte, para no afirmar que alguien ha pagado.
 */
export function balanceSentence(member: BalanceFacts, perspective: "self" | "other", proposed?: PendingTotals): BalancePart[] {
  const self = perspective === "self";
  const parts: BalancePart[] = [];
  if (member.balanceCents < 0) parts.push({ key: self ? "expenses.widgets.youOweAmount" : "expenses.balances.owesAmount", amountCents: -member.balanceCents });
  else if (member.balanceCents > 0) parts.push({ key: self ? "expenses.widgets.owedToYouAmount" : "expenses.balances.isOwedAmount", amountCents: member.balanceCents });
  else parts.push({ key: self ? "expenses.widgets.allSettled" : "expenses.balances.settled" });
  // Los saldos y los pagos se leen por separado: lo propuesto nunca pasa de lo pendiente.
  const proposedOut = Math.min(proposed?.pendingOutCents ?? 0, member.pendingOutCents);
  const proposedIn = Math.min(proposed?.pendingInCents ?? 0, member.pendingInCents);
  if (member.pendingOutCents > proposedOut) parts.push({ key: self ? "expenses.widgets.youPendingOut" : "expenses.balances.pendingOut", amountCents: member.pendingOutCents - proposedOut });
  if (proposedOut > 0) parts.push({ key: "expenses.balances.proposedOut", amountCents: proposedOut });
  if (member.pendingInCents > proposedIn) parts.push({ key: self ? "expenses.widgets.youPendingIn" : "expenses.balances.pendingIn", amountCents: member.pendingInCents - proposedIn });
  if (proposedIn > 0) parts.push({ key: "expenses.balances.proposedIn", amountCents: proposedIn });
  return parts;
}

/** Por miembro, lo que suman los pagos pendientes que propuso fogarr al saldar cuentas (RF-GAS-42). */
export function proposedTotals(pending: ReadonlyArray<{ fromMemberId: string; toMemberId: string; amountCents: number; status: string; origin?: string | undefined }>): Map<string, PendingTotals> {
  return pendingTotals(pending.filter((settlement) => settlement.status === "PENDING" && settlement.origin === "CLOSING"));
}

/** Una fila de la lista de saldos del widget. */
export interface BalanceSummaryRow {
  memberId: string;
  displayName: string;
  /** `true` si es quien mira. */
  isMe: boolean;
  /** `true` si ya no está en el hogar (sigue porque su saldo no es cero, RF-GAS-35 CA2). */
  former: boolean;
  balanceCents: number;
  sentence: BalancePart[];
}

/** «Tu saldo»: lo de quien mira y, con más de dos miembros, la lista de todos. */
export interface BalanceSummary {
  /** Saldo real de quien mira: positivo, le deben; negativo, debe (0 si no aparece). */
  balanceCents: number;
  pendingOutCents: number;
  pendingInCents: number;
  /** Frase de quien mira, con lo pendiente junto al saldo. */
  sentence: BalancePart[];
  /** Saldos de todos, en el orden de la API, si hay más de dos miembros; si no, `null`. */
  members: BalanceSummaryRow[] | null;
}

/**
 * Resume `balances.get` para quien mira. No usa el plan (`plan`, `myDebts`): el plan sale de los
 * saldos PROYECTADOS y mezclarlo con el saldo real daba «Debes 40 €» con la lista vacía cuando
 * había un pago de 40 € pendiente; aquí se dice «Debes 40 € · 40 € pendientes de confirmación».
 */
export function balanceSummary(balances: Pick<Balances, "members">, me: string, proposed?: ReadonlyMap<string, PendingTotals>): BalanceSummary {
  const mine = balances.members.find((member) => member.memberId === me);
  const facts: BalanceFacts = mine ?? { balanceCents: 0, pendingOutCents: 0, pendingInCents: 0 };
  const members =
    balances.members.length >= BALANCE_LIST_MIN_MEMBERS
      ? balances.members.map((member) => ({
          memberId: member.memberId,
          displayName: member.displayName,
          isMe: member.memberId === me,
          former: member.status === "FORMER",
          balanceCents: member.balanceCents,
          sentence: balanceSentence(member, "other", proposed?.get(member.memberId)),
        }))
      : null;
  return {
    balanceCents: facts.balanceCents,
    pendingOutCents: facts.pendingOutCents,
    pendingInCents: facts.pendingInCents,
    sentence: balanceSentence(facts, "self", proposed?.get(me)),
    members,
  };
}
