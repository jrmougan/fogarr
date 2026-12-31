// Presupuestos mensuales por categoría (docs/spec/02-gastos.md, RF-GAS-48 y RF-GAS-49).
// Puro: el mes en curso lo pasa quien llama, calculado en la zona del hogar. Un presupuesto
// es una REGLA vigente en un intervalo semiabierto de meses `[validFrom, validTo)`, con
// ambos extremos en el día 1; `validTo` nulo = indefinida.
import { addToPlainDate, isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

/** Mes civil "YYYY-MM", de 1900 a 2999: los mismos años que la analítica. */
export type Month = string;

const MONTH_PATTERN = /^(19|2\d)\d{2}-(0[1-9]|1[0-2])$/;

export function isMonth(value: string): value is Month {
  return MONTH_PATTERN.test(value);
}

/** Mes al que pertenece una fecha civil. */
export function monthOf(date: PlainDate): Month {
  if (!isPlainDate(date)) throw new RangeError(`Fecha civil no válida: "${date}"`);
  return date.slice(0, 7);
}

/** Día 1 del mes. */
export function monthStart(month: Month): PlainDate {
  if (!isMonth(month)) throw new RangeError(`Mes no válido: "${month}"`);
  return `${month}-01`;
}

/** El mes que queda `delta` meses después (o antes, si es negativo). */
export function addMonths(month: Month, delta: number): Month {
  return addToPlainDate(monthStart(month), { months: delta }).slice(0, 7);
}

/** Primer y último día del mes, ambos incluidos: el rango con el que se filtra el listado. */
export function monthDates(month: Month): { from: PlainDate; to: PlainDate } {
  const from = monthStart(month);
  return { from, to: addToPlainDate(addToPlainDate(from, { months: 1 }), { days: -1 }) };
}

// ---------------------------------------------------------------------------------------
// Semáforo (RF-GAS-48)

export const BUDGET_STATUSES = ["OK", "WARNING", "OVER"] as const;
export type BudgetStatus = (typeof BUDGET_STATUSES)[number];

/** A partir de este porcentaje, ámbar. */
export const BUDGET_WARNING_PERCENT = 80;

/** Porcentajes que avisan al cruzarse (RF-GAS-50 CA2), de menor a mayor. */
export const BUDGET_ALERT_PERCENTS = [BUDGET_WARNING_PERCENT, 100] as const;

/** Los porcentajes que lo gastado ya ha alcanzado, de menor a mayor. Con céntimos enteros, como el semáforo. */
export function reachedAlerts(spentCents: number, amountCents: number): number[] {
  return BUDGET_ALERT_PERCENTS.filter((percent) => spentCents * 100 >= amountCents * percent);
}

export interface BudgetProgress {
  /** Gastado sobre el límite, en tanto por ciento entero truncado; puede pasar de 100. */
  percentage: number;
  /** Lo que se pinta en la barra: el porcentaje recortado a 100. */
  barPercent: number;
  /** `OVER` (rojo): más del 100 %. `WARNING` (ámbar): del 80 % al 100 %, incluidos. `OK`: el resto. */
  status: BudgetStatus;
}

/**
 * Estado de un presupuesto. El semáforo se decide con céntimos enteros, no con el
 * porcentaje truncado: gastar un céntimo de más ya es rojo aunque el porcentaje diga 100.
 */
export function budgetProgress(spentCents: number, amountCents: number): BudgetProgress {
  if (!Number.isSafeInteger(spentCents) || spentCents < 0) throw new RangeError("budgetProgress: lo gastado debe ser un entero ≥ 0");
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new RangeError("budgetProgress: el límite debe ser un entero > 0");
  const percentage = Math.floor((spentCents * 100) / amountCents);
  const status: BudgetStatus = spentCents > amountCents ? "OVER" : spentCents * 100 >= amountCents * BUDGET_WARNING_PERCENT ? "WARNING" : "OK";
  return { percentage, barPercent: Math.min(100, percentage), status };
}

// ---------------------------------------------------------------------------------------
// Reglas (RF-GAS-49)

export interface BudgetRule {
  id: string;
  amountCents: number;
  /** Día 1 del primer mes de vigencia. */
  validFrom: PlainDate;
  /** Día 1 del primer mes SIN vigencia; nulo = indefinida. */
  validTo: PlainDate | null;
}

type Interval = Pick<BudgetRule, "validFrom" | "validTo">;

/** ¿Está la regla vigente en ese mes? */
export function ruleCovers(rule: Interval, month: Month): boolean {
  const first = monthStart(month);
  return rule.validFrom <= first && (rule.validTo === null || first < rule.validTo);
}

/** La regla vigente en ese mes, si la hay (las de una categoría no se solapan). */
export function ruleFor<T extends Interval>(rules: readonly T[], month: Month): T | null {
  return rules.find((rule) => ruleCovers(rule, month)) ?? null;
}

/** ¿Comparten algún mes dos reglas? (intervalos semiabiertos). */
export function rulesOverlap(a: Interval, b: Interval): boolean {
  return (b.validTo === null || a.validFrom < b.validTo) && (a.validTo === null || b.validFrom < a.validTo);
}

/** ¿Solapa alguna regla de un grupo con alguna del otro? (RF-GAS-46 CA2). */
export function anyOverlap(a: readonly Interval[], b: readonly Interval[]): boolean {
  return a.some((left) => b.some((right) => rulesOverlap(left, right)));
}

/**
 * Meses desde los que se puede fijar un presupuesto: el mes en curso o uno posterior. Los
 * meses pasados son histórico y no se reescriben (RF-GAS-49 CA2).
 */
export function canSetFrom(month: Month, currentMonth: Month): boolean {
  return isMonth(month) && month >= currentMonth;
}

export interface BudgetSetPlan {
  /** La regla ya empieza ese mes: solo cambia su importe. */
  update?: { id: string; amountCents: number };
  /** La regla vigente empezó antes: se cierra en ese mes y conserva su histórico. */
  close?: { id: string; validTo: PlainDate };
  /** Regla nueva desde ese mes, hasta donde llegaba la que sustituye. */
  insert?: { amountCents: number; validFrom: PlainDate; validTo: PlainDate | null };
}

/**
 * Qué hay que escribir para que el presupuesto de una categoría valga `amountCents` desde
 * `fromMonth` (RF-GAS-49): los meses anteriores no cambian (CA2) y lo que estuviera fijado
 * para después de la regla sustituida, tampoco. `null`: ya vale eso y no hay nada que hacer.
 */
export function planBudgetSet(rules: readonly BudgetRule[], fromMonth: Month, amountCents: number): BudgetSetPlan | null {
  const first = monthStart(fromMonth);
  const current = ruleFor(rules, fromMonth);
  if (current) {
    if (current.amountCents === amountCents) return null;
    if (current.validFrom === first) return { update: { id: current.id, amountCents } };
    return { close: { id: current.id, validTo: first }, insert: { amountCents, validFrom: first, validTo: current.validTo } };
  }
  // Sin regla vigente ese mes: la nueva llega hasta la siguiente que ya estuviera fijada.
  const later = rules.filter((rule) => rule.validFrom > first).sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1))[0];
  return { insert: { amountCents, validFrom: first, validTo: later?.validFrom ?? null } };
}

export interface BudgetRemovePlan {
  /** La regla vigente empezó antes del mes en curso: se cierra y conserva su histórico. */
  close?: { id: string; validTo: PlainDate };
  /** Reglas que empiezan en el mes en curso o después: no tienen histórico, se borran. */
  remove: string[];
}

/**
 * Qué hay que escribir para quitar el presupuesto de una categoría a partir del mes en
 * curso (RF-GAS-49 CA4): los meses anteriores conservan lo que tenían. `null`: no hay nada
 * que quitar.
 */
export function planBudgetRemove(rules: readonly BudgetRule[], currentMonth: Month): BudgetRemovePlan | null {
  const first = monthStart(currentMonth);
  const plan: BudgetRemovePlan = { remove: rules.filter((rule) => rule.validFrom >= first).map((rule) => rule.id) };
  const open = rules.find((rule) => rule.validFrom < first && (rule.validTo === null || rule.validTo > first));
  if (open) plan.close = { id: open.id, validTo: first };
  return plan.close || plan.remove.length > 0 ? plan : null;
}
