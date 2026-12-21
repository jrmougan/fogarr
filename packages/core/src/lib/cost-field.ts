// Reglas puras de `<CostField />` y `<CostBadge />` (RF-NUC-125), comunes a la web y la
// aplicación. Solo deciden lo que se ofrece en pantalla: quien decide de verdad es el servidor.
import { COST_PROVIDER } from "../kernel/cost-policy";
import { addToPlainDate, comparePlainDate, isPlainDate, type PlainDate } from "./dates";
import { toCents } from "./money";

/** Tope de un importe, el mismo que admite un gasto (999 999,99). */
export const COST_AMOUNT_MAX_CENTS = 99_999_999;
/** Margen hacia el futuro que admite la fecha de un gasto: un coste que va a Gastos lo respeta. */
export const COST_EXPENSE_MAX_FUTURE_DAYS = 1;

/** Lo que hace falta del hogar para saber si se ofrece Gastos (`households.get`). */
export interface CostHousehold {
  status: string;
  modules: ReadonlyArray<{ id: string; enabled: boolean }>;
  permissions: readonly string[];
}

/**
 * ¿Se ofrece llevar un coste a Gastos? `settling`: se ofrecería, pero el hogar está saldando
 * cuentas y no admite gastos. `none`: Gastos desactivado, sin permiso u hogar archivado.
 */
export function expenseOffer(household: CostHousehold | undefined): "offered" | "settling" | "none" {
  if (!household) return "none";
  const active = household.modules.some((module) => module.id === COST_PROVIDER.moduleId && module.enabled);
  if (!active || !household.permissions.includes(COST_PROVIDER.createPermission)) return "none";
  if (household.status === "ACTIVE") return "offered";
  return household.status === "SETTLING" ? "settling" : "none";
}

/** ¿Se puede «Pasar a Gastos»? Sin gasto y con importe; un estado desconocido no se ofrece. */
export function isLinkableCost(cost: { status: string; amountCents: number }): boolean {
  return (cost.status === "UNLINKED" || cost.status === "DETACHED") && cost.amountCents > 0;
}

/** Lo que se usa de un descriptor de módulo para saber si admite gastos imputados. */
interface TargetDescriptor {
  id: string;
  costs?: { readPermission: string } | undefined;
  entities: ReadonlyArray<{ costAllocationPermission?: string | undefined }>;
}

/** ¿Puede el miembro imputar gastos a algo de este módulo, o dejar de imputarlos? (RF-NUC-174). Decide el servidor. */
export function canAllocateTo(household: CostHousehold | undefined, descriptor: TargetDescriptor): boolean {
  if (household?.status !== "ACTIVE" || !household.modules.some((module) => module.id === descriptor.id && module.enabled)) return false;
  const may = (permission: string | undefined) => permission !== undefined && household.permissions.includes(permission);
  return may(descriptor.costs?.readPermission) && descriptor.entities.some((entity) => may(entity.costAllocationPermission));
}

/**
 * ¿Están bloqueados el importe, la fecha y el pagador? Lo están si el coste tiene un gasto que
 * quien mira no puede cambiar: el servidor rechazaría guardar (`COST_LOCKED_*`).
 */
export function costFieldLock(household: Pick<CostHousehold, "status" | "modules"> | undefined, cost: Pick<ExistingCost, "status" | "link"> | undefined): "SETTLING" | "FORBIDDEN" | null {
  if (!household || cost?.status !== "LINKED" || cost.link?.editHref) return null;
  // Con Gastos desactivado el gasto no limita nada. Activo y sin `link`, quien mira no puede verlo.
  if (!household.modules.some((module) => module.id === COST_PROVIDER.moduleId && module.enabled)) return null;
  return household.status === "SETTLING" ? "SETTLING" : "FORBIDDEN";
}

/** Lo tecleado en el campo. */
export interface CostFieldValues {
  amountText: string;
  date: string;
  paidByMemberId: string;
  addToExpenses: boolean;
}

/** Lo que el formulario del módulo manda a su escritura (`recordCost` en el servidor). */
export interface CostFieldOutput {
  amountCents: number;
  date: PlainDate;
  paidByMemberId: string;
  /** `undefined` solo si el coste ya tiene gasto: no hay nada que decidir. */
  createExpense: boolean | undefined;
}

export type CostFieldProblem = "INVALID_AMOUNT" | "ZERO_LINKED" | "INVALID_DATE" | "FUTURE_DATE" | "INVALID_PAYER" | "FORMER_PAYER";
export type CostFieldProblems = Partial<Record<"amount" | "date" | "payer", CostFieldProblem>>;

/** Lo que se usa de un coste guardado (`costSchema`; `lib` no importa el contrato). */
interface ExistingCost {
  status: string;
  amountCents: number;
  date: PlainDate;
  paidByMemberId: string | null;
  /** Su gasto, si está enlazado y se puede ver. Sin él (Gastos desactivado), el gasto no limita nada. */
  link?: { editHref: string | null } | null | undefined;
}

/** Valores iniciales: los del coste guardado o, si es nuevo, hoy y el miembro actual. */
export function initialCostValues(input: { cost?: ExistingCost | undefined; today: PlainDate; selfMemberId: string; decimalSeparator?: string | undefined }): CostFieldValues {
  const { cost, today, selfMemberId, decimalSeparator = "," } = input;
  if (!cost) return { amountText: "", date: today, paidByMemberId: selfMemberId, addToExpenses: true };
  return {
    amountText: `${Math.trunc(cost.amountCents / 100)}${decimalSeparator}${String(cost.amountCents % 100).padStart(2, "0")}`,
    date: cost.date,
    paidByMemberId: cost.paidByMemberId ?? selfMemberId,
    // Un coste ya registrado no estrena gasto salvo que se pida.
    addToExpenses: false,
  };
}

/** Importe tecleado → céntimos (0 incluido); `null` si no es un importe admisible. */
export function parseCostAmount(text: string): number | null {
  try {
    const cents = toCents(text);
    return cents >= 0 && cents <= COST_AMOUNT_MAX_CENTS ? cents : null;
  } catch {
    return null;
  }
}

/** Valida lo tecleado. Sin problemas, `output` es lo que se envía; con alguno, `null`. */
export function checkCostField(
  values: CostFieldValues,
  context: {
    today: PlainDate;
    /** La casilla «Añadir a Gastos» está en pantalla. */
    offersExpense: boolean;
    cost?: ExistingCost | undefined;
    /** Miembros que ya salieron del hogar. */
    formerMemberIds?: readonly string[] | undefined;
  },
): { output: CostFieldOutput | null; problems: CostFieldProblems } {
  const linked = context.cost?.status === "LINKED";
  // Si no se ofrece, `false` explícito: con `undefined` el servidor lo intentaría y volvería
  // con un aviso que el usuario no puede evitar.
  const createExpense = linked ? undefined : context.offersExpense && values.addToExpenses;
  const amountCents = parseCostAmount(values.amountText);
  const problems: CostFieldProblems = {};
  if (amountCents === null) problems.amount = "INVALID_AMOUNT";
  else if (amountCents === 0 && linked && context.cost?.link) problems.amount = "ZERO_LINKED";
  if (!isPlainDate(values.date)) problems.date = "INVALID_DATE";
  else if (
    // Al crear el gasto, el servidor valida siempre la fecha; en uno que ya existe, solo si cambia.
    (createExpense || (linked && values.date !== context.cost?.date)) &&
    comparePlainDate(values.date, addToPlainDate(context.today, { days: COST_EXPENSE_MAX_FUTURE_DAYS })) > 0
  ) {
    problems.date = "FUTURE_DATE";
  }
  if (!values.paidByMemberId) problems.payer = "INVALID_PAYER";
  // Un gasto nuevo no puede pagarlo quien ya no está; en un coste guardado se conserva.
  else if (createExpense && context.formerMemberIds?.includes(values.paidByMemberId)) problems.payer = "FORMER_PAYER";
  if (amountCents === null || Object.keys(problems).length > 0) return { output: null, problems };
  return { output: { amountCents, date: values.date, paidByMemberId: values.paidByMemberId, createExpense }, problems };
}
