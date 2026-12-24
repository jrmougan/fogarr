import { NotFoundError, ConflictError } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { budgetProgress, canSetFrom, isMonth, monthDates, monthOf, planBudgetRemove, planBudgetSet, ruleFor, type Month } from "@fogarr/module-expenses/domain/budgets";
import { MAX_AMOUNT_CENTS } from "@fogarr/module-expenses/domain/splits";
import type { Budget, BudgetItem, BudgetList, BudgetListInput, BudgetSetInput } from "@fogarr/module-expenses/domain/types";
import { sumInt, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { categoryName, loadEffectiveCategories, type CategoryRow } from "./categories.service";
import { ExpenseInputError, isUniqueViolation, requireActiveHousehold, requireNotEphemeral } from "./errors";
import { budgetLockKey } from "./locks";
import { loadMembers } from "./members";

// Presupuestos mensuales por categoría (docs/spec/02-gastos.md, RF-GAS-48 y RF-GAS-49). Un
// presupuesto es una regla vigente desde un mes hasta que se cambie o se quite; qué filas
// escribir lo decide el dominio (`planBudgetSet`, `planBudgetRemove`). Céntimos de extremo
// a extremo.

const RULE_COLUMNS = ["id", "categoryId", "amountCents", "validFrom", "validTo"] as const;
const UNIQUE_RULE = "expenses_budget_householdId_categoryId_validFrom_key";

/** El mes en curso, en la zona horaria del hogar (RF-GAS-48 CA1). */
function currentMonthOf(ctx: HouseholdContext): Month {
  return monthOf(todayIn(ctx.household.timezone, ctx.now));
}

/**
 * Lo gastado en un mes por categoría: la suma del IMPORTE TOTAL de los gastos con fecha en
 * ese mes (RF-GAS-48 CA1), agregada en la base de datos. Es la misma cifra que da el resumen
 * del listado al filtrar por esa categoría y esas fechas.
 */
async function spentByCategory(db: TenantDb, month: Month): Promise<Map<string, number>> {
  const { from, to } = monthDates(month);
  const rows = await db
    .selectFrom("expenses_expense")
    .select((eb) => ["expenses_expense.categoryId", sumInt(eb, "expenses_expense.amountCents").as("spentCents")])
    .where("expenses_expense.date", ">=", from)
    .where("expenses_expense.date", "<=", to)
    .groupBy("expenses_expense.categoryId")
    .execute();
  return new Map(rows.map((row) => [row.categoryId, row.spentCents]));
}

/** Cada categoría del hogar en un mes: su regla vigente, si la tiene, y lo gastado. */
export async function loadBudgetMonth(db: TenantDb, month: Month): Promise<Array<{ category: CategoryRow; rule: Budget | null; spentCents: number }>> {
  const categories = await loadEffectiveCategories(db);
  const rules = await db.selectFrom("expenses_budget").select(RULE_COLUMNS).execute();
  const spent = await spentByCategory(db, month);
  return categories.map((category) => ({
    category,
    rule: ruleFor(rules.filter((candidate) => candidate.categoryId === category.id), month),
    spentCents: spent.get(category.id) ?? 0,
  }));
}

/**
 * La parte de cada miembro en lo gastado en un mes, por categoría y en orden canónico (RF-GAS-50 CA1), también
 * la de quien ya salió. La de un menor con tutores es suya: esto es consumo, no deuda.
 */
async function sharesByCategory(db: TenantDb, month: Month): Promise<Map<string, NonNullable<BudgetItem["members"]>>> {
  const { from, to } = monthDates(month);
  const rows = await db
    .selectFrom("expenses_split")
    .innerJoin("expenses_expense", "expenses_expense.id", "expenses_split.expenseId")
    .select((eb) => ["expenses_expense.categoryId", "expenses_split.memberId", sumInt(eb, "expenses_split.amountCents").as("shareCents")])
    .where("expenses_expense.date", ">=", from)
    .where("expenses_expense.date", "<=", to)
    .groupBy(["expenses_expense.categoryId", "expenses_split.memberId"])
    .execute();
  const order = new Map((await loadMembers(db)).map((member, index) => [member.id, index]));
  const shares = new Map<string, NonNullable<BudgetItem["members"]>>();
  for (const { categoryId, memberId, shareCents } of rows.sort((a, b) => (order.get(a.memberId) ?? 0) - (order.get(b.memberId) ?? 0))) {
    if (shareCents === 0) continue;
    shares.set(categoryId, [...(shares.get(categoryId) ?? []), { memberId, shareCents }]);
  }
  return shares;
}

/**
 * Presupuestos de un mes (`contract.expenses.budgets.list`): por cada categoría con regla
 * vigente ese mes, lo gastado, el porcentaje, el semáforo y la parte de cada miembro; el resto
 * de categorías va en «Sin presupuesto» (RF-GAS-48 CA4). Sin `month`, el mes en curso; se puede
 * consultar cualquier mes (RF-GAS-49 CA3). Vale también en hogares archivados: es una lectura.
 * Todo sale de la misma instantánea: las partes suman lo gastado aunque a la vez se cree un gasto.
 */
export async function listBudgets(ctx: HouseholdContext, input: BudgetListInput): Promise<BudgetList> {
  requirePermission(ctx, "expenses.budget.read");
  const currentMonth = currentMonthOf(ctx);
  const month = input.month ?? currentMonth;
  if (!isMonth(month)) throw new ExpenseInputError("INVALID_MONTH", "El mes debe tener la forma AAAA-MM");
  const { rows, shares } = await ctx.db.transaction(
    async (tx) => ({ rows: await loadBudgetMonth(tx, month), shares: await sharesByCategory(tx, month) }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

  const output: BudgetList = { items: [], nextCursor: null, month, currentMonth, unbudgeted: [] };
  for (const { category, rule, spentCents } of rows) {
    if (!rule) {
      output.unbudgeted.push({ categoryId: category.id, spentCents });
      continue;
    }
    const progress = budgetProgress(spentCents, rule.amountCents);
    output.items.push({ budget: rule, spentCents, percentage: progress.percentage, status: progress.status, members: shares.get(category.id) ?? [] });
  }
  return output;
}

/** La categoría debe verla el hogar; una ajena o inexistente responde 404, sin distinguir. */
async function visibleCategory(tx: TenantDb, categoryId: string): Promise<CategoryRow> {
  const category = (await loadEffectiveCategories(tx)).find((candidate) => candidate.id === categoryId);
  if (!category) throw new NotFoundError("Categoría no encontrada");
  return category;
}

/** Nombre de la categoría para la actividad: el de una de sistema se guarda como clave y se traduce al leer. */
const categoryParam = (category: CategoryRow, t: Translate) => (category.isSystem ? { i18n: `expenses.systemCategory.${category.key}` } : categoryName(category, t));

/**
 * Serializa las escrituras de presupuestos de una categoría y devuelve sus reglas. `FOR
 * UPDATE` no basta: no bloquea huecos, y dos altas simultáneas de reglas que se solapan (sin
 * filas que bloquear todavía, o con `validFrom` distintos) pasarían las dos. El bloqueo de
 * aviso por (hogar, categoría) sí lo impide; las reglas se leen DESPUÉS de obtenerlo, con lo
 * último confirmado.
 */
async function lockRules(tx: TenantDb, categoryId: string) {
  await tx.lockKey(budgetLockKey(categoryId));
  return tx.selectFrom("expenses_budget").select(RULE_COLUMNS).where("categoryId", "=", categoryId).forUpdate().execute();
}

/**
 * Fija el presupuesto mensual de una categoría desde un mes (`contract.expenses.budgets.set`;
 * RF-GAS-48, RF-GAS-49). Por defecto, desde el mes en curso. Los meses anteriores conservan
 * lo que tenían: por eso no se puede fijar desde un mes pasado (422 `INVALID_MONTH`).
 */
export async function setBudget(ctx: HouseholdContext, input: BudgetSetInput & { categoryId: string }, t: Translate): Promise<Budget> {
  requirePermission(ctx, "expenses.budget.manage");
  requireActiveHousehold(ctx);
  requireNotEphemeral(ctx.household);
  const amountCents = input.amountCents;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
    throw new ExpenseInputError("INVALID_AMOUNT", "El importe debe ser un entero de céntimos mayor que cero");
  }
  const currentMonth = currentMonthOf(ctx);
  const fromMonth = input.fromMonth ?? currentMonth;
  if (!canSetFrom(fromMonth, currentMonth)) throw new ExpenseInputError("INVALID_MONTH", "Un presupuesto se fija desde el mes en curso o uno posterior");

  try {
    return await ctx.db.transaction(async (tx) => {
      // Primero el bloqueo y después la categoría: si otro la está borrando, se espera y
      // aquí ya no existe (404), en lugar de escribir una regla de una categoría borrada.
      const rules = await lockRules(tx, input.categoryId);
      const category = await visibleCategory(tx, input.categoryId);
      const previous = ruleFor(rules, fromMonth);
      const plan = planBudgetSet(rules, fromMonth, amountCents);
      if (plan === null) {
        if (!previous) throw new Error("Sin regla vigente siempre hay algo que escribir");
        return previous;
      }
      let id = plan.update?.id ?? "";
      if (plan.update) await tx.updateTable("expenses_budget").set({ amountCents, updatedAt: ctx.now }).where("id", "=", plan.update.id).execute();
      if (plan.close) await tx.updateTable("expenses_budget").set({ validTo: plan.close.validTo, updatedAt: ctx.now }).where("id", "=", plan.close.id).execute();
      if (plan.insert) {
        id = createId();
        await tx
          .insertInto("expenses_budget")
          .values({ id, categoryId: category.id, ...plan.insert, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
          .execute();
      }
      await emit(
        ctx,
        "expenses.budget.changed",
        { categoryId: category.id },
        {
          tx,
          ref: { moduleId: "expenses", entityType: "budget", entityId: id },
          summaryKey: "expenses.activity.budget.set",
          summaryParams: { category: categoryParam(category, t), month: fromMonth },
          changes: { amountCents: { from: previous?.amountCents ?? null, to: amountCents } },
        },
      );
      const rule = await tx.selectFrom("expenses_budget").select(RULE_COLUMNS).where("id", "=", id).executeTakeFirstOrThrow();
      return rule;
    });
  } catch (error) {
    // Dos personas fijan a la vez el primer presupuesto de la misma categoría.
    if (isUniqueViolation(error, UNIQUE_RULE)) throw new ConflictError("El presupuesto de esa categoría acaba de cambiar");
    throw error;
  }
}

/**
 * Quita el presupuesto de una categoría a partir del mes en curso
 * (`contract.expenses.budgets.remove`; RF-GAS-49 CA4): la regla vigente se cierra y los
 * meses anteriores conservan su histórico. Sin presupuesto vigente ni futuro, 404.
 */
export async function removeBudget(ctx: HouseholdContext, input: { categoryId: string }, t: Translate): Promise<{ id: string }> {
  requirePermission(ctx, "expenses.budget.manage");
  requireActiveHousehold(ctx);
  const currentMonth = currentMonthOf(ctx);
  return ctx.db.transaction(async (tx) => {
    const rules = await lockRules(tx, input.categoryId);
    const category = await visibleCategory(tx, input.categoryId);
    const plan = planBudgetRemove(rules, currentMonth);
    if (plan === null) throw new NotFoundError("Esa categoría no tiene presupuesto");
    const previous = ruleFor(rules, currentMonth);
    if (plan.close) await tx.updateTable("expenses_budget").set({ validTo: plan.close.validTo, updatedAt: ctx.now }).where("id", "=", plan.close.id).execute();
    if (plan.remove.length > 0) await tx.deleteFrom("expenses_budget").where("id", "in", plan.remove).execute();
    await emit(
      ctx,
      "expenses.budget.changed",
      { categoryId: category.id },
      {
        tx,
        summaryKey: "expenses.activity.budget.removed",
        summaryParams: { category: categoryParam(category, t), month: currentMonth },
        changes: { amountCents: { from: previous?.amountCents ?? null, to: null } },
      },
    );
    return { id: category.id };
  });
}

/** Presupuestos por identificador de regla, para el resolutor de entidades. */
export async function findBudgetsByIds(db: TenantDb, ids: string[]) {
  if (ids.length === 0) return [];
  return db.selectFrom("expenses_budget").select(["id", "categoryId", "validFrom"]).where("id", "in", ids).execute();
}
