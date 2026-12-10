// Qué enseña cada pantalla de Gastos en la aplicación según el hogar y los permisos de quien
// mira (docs/spec/02-gastos.md, apartados 6 y 7). Puro. Solo OCULTA controles: quien decide es
// el servidor, que vuelve a comprobarlo todo en cada petición.
import type { Balances, PlannedPaymentOutput, Settlement } from "@fogarr/module-expenses/domain/types";

/** Lo que hace falta del hogar (`households.get`). */
export interface HouseholdFacts {
  type: string;
  status: string;
  permissions: readonly string[];
  member: { id: string };
}

const has = (household: HouseholdFacts, permission: string) => household.permissions.includes(permission);

/** Los gastos solo se escriben con el hogar `ACTIVE` (`SETTLING` deja saldar, pero no apuntar; RF-GAS-09). */
export const expensesWritable = (household: HouseholdFacts) => household.status === "ACTIVE";

/** En el hogar personal no hay reparto, saldos ni pagos (RF-GAS-03, RF-GAS-56 CA2). */
export const isPersonal = (household: HouseholdFacts) => household.type === "PERSONAL";

/** ¿Puede apuntar gastos? */
export function canCreateExpense(household: HouseholdFacts): boolean {
  return expensesWritable(household) && has(household, "expenses.expense.create");
}

/**
 * Editar y borrar un gasto (apartado 7): el propio con `…Own`; el de otro miembro, con el
 * permiso completo (`expenses.expense.update` / `.delete`), como comprueba el servicio.
 */
export function expensePermissions(household: HouseholdFacts, expense: { createdByMemberId: string | null }): { edit: boolean; remove: boolean } {
  if (!expensesWritable(household)) return { edit: false, remove: false };
  const mine = expense.createdByMemberId === household.member.id;
  return {
    edit: has(household, mine ? "expenses.expense.updateOwn" : "expenses.expense.update"),
    remove: has(household, mine ? "expenses.expense.deleteOwn" : "expenses.expense.delete"),
  };
}

/** ¿Puede declarar pagos? Se salda también con el hogar en `SETTLING`; archivado, no. */
export function canDeclareSettlement(household: HouseholdFacts): boolean {
  return !isPersonal(household) && household.status !== "ARCHIVED" && has(household, "expenses.settlement.create");
}

export type PlanAction = "pay" | "received" | "register";

/**
 * Botón de una fila del plan (apartado 6.4): «Pagar» si debo yo, «Me han pagado» si cobro yo
 * y, para quien gestiona liquidaciones, «Registrar pago» entre otros dos. `null`: ninguno.
 */
export function planAction(payment: PlannedPaymentOutput, me: string, manages: boolean): PlanAction | null {
  if (payment.fromMemberId === me) return "pay";
  if (payment.toMemberId === me) return "received";
  return manages ? "register" : null;
}

/** Mi saldo (0 si no aparezco: saldo cero y ya no soy miembro). */
export function myBalanceCents(balances: Pick<Balances, "members">, me: string): number {
  return balances.members.find((member) => member.memberId === me)?.balanceCents ?? 0;
}

/** Clave de la frase de un pago visto por quien mira («{from} dice que te ha pagado»…). */
export function settlementSentenceKey(settlement: Pick<Settlement, "fromMemberId" | "toMemberId" | "status">, me: string): string {
  const pending = settlement.status === "PENDING";
  if (settlement.toMemberId === me) return pending ? "expenses.settlements.sentence.pendingToMe" : "expenses.settlements.sentence.toMe";
  if (settlement.fromMemberId === me) return pending ? "expenses.settlements.sentence.pendingFromMe" : "expenses.settlements.sentence.fromMe";
  return pending ? "expenses.settlements.sentence.pending" : "expenses.settlements.sentence.other";
}

/**
 * Pagos pendientes que me tocan: primero los que puedo resolver yo (confirmar), después los
 * míos que esperan a otra persona (como el widget de la web).
 */
export function pendingForMe(settlements: readonly Settlement[], me: string): Settlement[] {
  const mine = settlements.filter((settlement) => settlement.status === "PENDING" && (settlement.can.confirm || settlement.fromMemberId === me || settlement.toMemberId === me));
  return [...mine.filter((settlement) => settlement.can.confirm), ...mine.filter((settlement) => !settlement.can.confirm)];
}

const KNOWN_STATUSES = ["PENDING", "CONFIRMED", "REJECTED", "CANCELLED", "VOIDED"];
const KNOWN_METHODS = ["CASH", "BIZUM", "TRANSFER", "OTHER"];

/** Clave del estado de un pago; uno que esta versión no conoce, «no disponible» (enumerado abierto). */
export const settlementStatusKey = (status: string) => (KNOWN_STATUSES.includes(status) ? `expenses.status.${status}` : "expenses.status.unknown");
/** Clave del método de un pago (enumerado abierto). */
export const settlementMethodKey = (method: string) => (KNOWN_METHODS.includes(method) ? `expenses.method.${method}` : "expenses.status.unknown");

const KNOWN_STRATEGIES = ["EQUAL", "CUSTOM", "PERCENT", "SHARES", "EXCLUSIVE", "ITEMIZED"];

/**
 * Un gasto con una estrategia que esta versión no sabe editar (una futura, o `ITEMIZED`, que
 * necesita el editor de líneas del ticket, aún solo en la web) se edita en la web para no
 * perder su reparto. El desglose de los demás no se toca al editar desde la aplicación.
 */
export function editableInApp(expense: { splitStrategy: string }): boolean {
  return KNOWN_STRATEGIES.includes(expense.splitStrategy) && expense.splitStrategy !== "ITEMIZED";
}
