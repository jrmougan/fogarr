// Políticas del módulo que dependen de una decisión del mantenedor todavía abierta
// (docs/spec/02-gastos.md, apartado 11). Cada una vive AQUÍ y solo aquí: cambiar la
// respuesta es cambiar una función o una constante de este fichero. Las que son un rol
// mínimo (preguntas 5 y 6) están en la tabla de permisos de `../descriptor.ts`.
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

/**
 * Pregunta 2 (menores y miembros sin cuenta), PENDIENTE DE CONFIRMAR. Por defecto, un
 * miembro entra en el reparto predeterminado solo si tiene cuenta (RF-GAS-18): los niños y
 * las personas sin cuenta quedan fuera y se añaden a mano o por pesos.
 */
export function defaultIncludeInSplit(member: { hasAccount: boolean }): boolean {
  return member.hasAccount;
}

/** Peso por defecto de un miembro en un reparto `SHARES` (RF-GAS-18). */
export const DEFAULT_SHARES = 1;

/**
 * Pregunta 7 (salida de un miembro con saldo pendiente), PENDIENTE DE CONFIRMAR. Se
 * permite: quien salió sigue apareciendo en los saldos, marcado como ex miembro, mientras
 * su saldo no sea cero (RF-GAS-35 CA2). Un ex miembro con saldo cero no se lista.
 */
export function showsInBalances(member: { active: boolean; balanceCents: number }): boolean {
  return member.active || member.balanceCents !== 0;
}

/** Días de margen hacia el futuro que admite la fecha de un gasto (RF-GAS-02 CA3). */
export const MAX_FUTURE_DAYS = 1;

/** Última fecha civil admitida para un gasto, dado «hoy» en la zona del hogar. */
export function latestExpenseDate(today: PlainDate): PlainDate {
  return addToPlainDate(today, { days: MAX_FUTURE_DAYS });
}
