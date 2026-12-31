import { DeniedError, DomainError, NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { CategoryError } from "@fogarr/module-expenses/domain/categories";
import { PurchaseError } from "@fogarr/module-expenses/domain/purchase";
import { RecurrenceError } from "@fogarr/module-expenses/domain/recurring";
import { SplitError } from "@fogarr/module-expenses/domain/splits";
import type { HouseholdContext } from "@/core/kernel";

/**
 * Dato de entrada no válido, con un código por causa (docs/spec/02-gastos.md, RF-GAS-01
 * CA3): 422 `INVALID_AMOUNT`, `SPLIT_SUM_MISMATCH`… El texto para el usuario sale de
 * `expenses.errors.<CODE>`; `data` solo lleva cifras del propio cálculo, nunca nombres.
 */
export class ExpenseInputError extends DomainError {
  readonly status = 422;
  readonly code: string;

  constructor(code: string, message: string, data?: Record<string, unknown>) {
    super(message, data);
    this.code = code;
  }
}

/**
 * El libro mayor del hogar no cuadra (Σ saldos ≠ 0; docs/spec/02-gastos.md, apartado 4.4,
 * invariante 2): el plan de pagos no se puede calcular. Ningún camino actual lo provoca;
 * si ocurre, es un dato corrupto. Error EXPLÍCITO (500 `LEDGER_INCONSISTENT`, con su texto)
 * en lugar de un 500 genérico, y se registra (sin importes ni nombres) para investigarlo.
 */
export class LedgerInconsistentError extends DomainError {
  readonly status = 500;
  readonly code = "LEDGER_INCONSISTENT";
}

/** Ejecuta una regla del dominio y traduce sus errores (`SplitError`, `CategoryError`, `RecurrenceError`, `PurchaseError`) a 422 con su código. */
export function fromDomain<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof SplitError) throw new ExpenseInputError(error.code, error.message, error.data);
    if (error instanceof PurchaseError) throw new ExpenseInputError(error.code, error.message, error.data);
    if (error instanceof CategoryError) throw new ExpenseInputError(error.code, error.message);
    if (error instanceof RecurrenceError) throw new ExpenseInputError(error.code, error.message);
    throw error;
  }
}

/**
 * Estado del hogar aplicado en el servidor (RF-GAS-09): crear, editar y borrar gastos y
 * gestionar categorías, etiquetas y ajustes exigen hogar `ACTIVE`. `ARCHIVED` ya lo corta
 * `requirePermission`; aquí se corta `SETTLING` («cerrado para liquidar»), que solo admite
 * lecturas y liquidaciones. Mismo código en los dos casos: 409 `HOUSEHOLD_NOT_WRITABLE`.
 */
export function requireActiveHousehold(ctx: HouseholdContext): void {
  if (ctx.household.status !== "ACTIVE") throw new PolicyError("HOUSEHOLD_NOT_WRITABLE", "El hogar no admite cambios en este estado");
}

/**
 * Presupuestos y gastos recurrentes no existen en hogares `EPHEMERAL` (RF-GAS-48, RF-GAS-51;
 * política del núcleo). Hoy no se puede crear ninguno (aplazados sin fecha): la regla queda
 * escrita para cuando existan.
 */
export function requireNotEphemeral(household: { type: string }): void {
  if (household.type === "EPHEMERAL") throw new DeniedError("NOT_AVAILABLE_IN_EPHEMERAL", "No disponible en este tipo de hogar");
}

/** ¿Es una violación de unicidad de PostgreSQL (23505)? Opcionalmente, de una restricción concreta. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const failure = error as { code?: unknown; constraint?: unknown } | null;
  return failure?.code === "23505" && (constraint === undefined || failure.constraint === constraint);
}

const CATEGORY_KEYS: ReadonlySet<unknown> = new Set(["expenses_expense_categoryId_fkey", "expenses_recurring_series_categoryId_fkey"]);

/**
 * La categoría se ha borrado entre comprobarla y guardar el gasto o la serie: es la misma respuesta
 * que si ya no existiera al empezar (RF-GAS-01 CA3). Se engancha a la escritura con `.catch`.
 */
export function goneCategory(error: unknown): never {
  const failure = error as { code?: unknown; constraint?: unknown } | null;
  if (failure?.code === "23503" && CATEGORY_KEYS.has(failure.constraint)) throw new ExpenseInputError("INVALID_CATEGORY", "La categoría ya no existe en este hogar");
  throw error;
}

/** El hogar se ha cerrado para borrarse mientras tanto (RF-NUC-28): para quien lo pide ya no existe. */
export const closedHousehold = () => new NotFoundError("Hogar no encontrado");
