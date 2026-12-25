import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { todayIn } from "@fogarr/core/lib/dates";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useExpenseList } from "@fogarr/module-expenses/client/use-expenses";
import { useTags } from "@fogarr/module-expenses/client/use-tags";
import { expenseFiltersFromSearch, isFilteredSearch } from "@fogarr/module-expenses/domain/expense-search";
import type { Category, Expense, ExpenseSearch, Settlement } from "@fogarr/module-expenses/domain/types";
import { can, type HouseholdView, type WebRegistry } from "@/core/household";
import { Button, Card } from "@/ui";
import { ColorDot } from "../components/color-dot";
import { ExpenseFilters } from "../components/expense-filters";
import { ExpensesTabs } from "../components/expenses-tabs";
import { SettlementRow, useSettlementSentence } from "../components/settlement-row";
import { useMoney } from "../components/use-money";

function ExpenseRow({ householdId, expense, category, payer }: { householdId: string; expense: Expense; category: Category | undefined; payer: string | undefined }) {
  const { money, date } = useMoney();
  const t = useTranslations();
  const hasReceipt = Boolean(expense.receiptAttachmentId) || (expense.receiptLineCount ?? 0) > 0;
  return (
    <li data-expense={expense.description}>
      <Link
        to="/h/$householdId/expenses/$expenseId"
        params={{ householdId, expenseId: expense.id }}
        className="flex min-h-11 items-center gap-3 rounded-card border border-border bg-surface p-3 hover:bg-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <span aria-hidden="true" className="text-xl">
          {category?.emoji ?? "📦"}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{expense.description}</span>
          <span className="truncate text-sm text-muted">
            {date(expense.date)}
            {payer ? ` · ${payer}` : ""} · {expense.splitSummary}
            {hasReceipt ? ` · ${t("expenses.home.withReceipt")}` : ""}
          </span>
          {expense.tags.length > 0 ? (
            <span className="mt-1 flex flex-wrap gap-2 text-xs text-muted">
              {expense.tags.map((tag) => (
                <span key={tag.id} className="inline-flex items-center gap-1">
                  <ColorDot color={tag.color} size={8} />
                  {tag.name}
                </span>
              ))}
            </span>
          ) : null}
        </span>
        <span className="font-semibold tabular-nums">{money(expense.amountCents, expense.currency)}</span>
      </Link>
    </li>
  );
}

type TimelineEntry = { kind: "expense"; expense: Expense } | { kind: "settlement"; settlement: Settlement };

/**
 * Cronología de una página tras otra: los gastos, con los pagos de su tramo intercalados por
 * fecha descendente (a igualdad de fecha, el pago va después de los gastos de ese día).
 */
export function timelineOf(pages: ReadonlyArray<{ items: Expense[]; settlements?: Settlement[] | undefined }>): TimelineEntry[] {
  return pages.flatMap((page) => {
    const entries: TimelineEntry[] = [];
    const settlements = [...(page.settlements ?? [])];
    for (const expense of page.items) {
      while (settlements[0] && settlements[0].date > expense.date) entries.push({ kind: "settlement", settlement: settlements.shift() as Settlement });
      entries.push({ kind: "expense", expense });
    }
    return [...entries, ...settlements.map((settlement) => ({ kind: "settlement" as const, settlement }))];
  });
}

/**
 * Inicio de Gastos (RF-GAS-07): cronología de gastos y pagos por fecha descendente con
 * filtros que viven en la URL y se aplican en el servidor (también por módulo de origen), resumen del filtro completo (solo
 * gastos) y «Cargar más».
 */
export function ExpensesHomePage({ household, registry, search, onSearch }: { household: HouseholdView; registry: WebRegistry; search: ExpenseSearch; onSearch(search: ExpenseSearch): void }) {
  const t = useTranslations();
  const { money } = useMoney();
  const members = useMembers(household.id, { includeInactive: true });
  const categories = useCategories(household.id);
  const tags = useTags(household.id);
  const list = useExpenseList(
    household.id,
    // Los mismos parámetros que la aplicación (`expenseFiltersFromSearch`).
    expenseFiltersFromSearch(search),
    // En el hogar personal no hay pagos (RF-GAS-03).
    { includeSettlements: household.type !== "PERSONAL" && can(household, "expenses.settlement.read") },
  );

  const info = useHousehold(household.id);
  const pages = list.data?.pages ?? [];
  const expenses = pages.flatMap((page) => page.items);
  const timeline = timelineOf(pages);
  const summary = pages[0]?.summary;
  const currency = expenses[0]?.currency ?? info.data?.currency;
  const categoryById = new Map((categories.data?.items ?? []).map((category) => [category.id, category]));
  const nameById = new Map((members.data?.items ?? []).map((member) => [member.id, member.displayName]));
  const filtered = isFilteredSearch(search);
  const writable = household.status === "ACTIVE" && can(household, "expenses.expense.create");
  const [openedAt] = useState(() => new Date());
  // Origen (RF-GAS-07): los módulos activos que pueden originar costes.
  const originIds = registry.descriptors.filter((descriptor) => descriptor.costs && household.modules.includes(descriptor.id)).map((descriptor): string => descriptor.id);
  const moduleName = (moduleId: string) => info.data?.modules.find((module) => module.id === moduleId)?.name ?? moduleId;
  const sentence = useSettlementSentence(household.member.id, (memberId) => nameById.get(memberId) ?? "—");

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-home">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold">{t("expenses.module.name")}</h1>
        {writable ? (
          <Button asChild>
            <Link to="/h/$householdId/expenses/new" params={{ householdId: household.id }} data-testid="expense-new">
              {t("expenses.home.new")}
            </Link>
          </Button>
        ) : null}
      </header>
      <ExpensesTabs household={household} />

      <ExpenseFilters
        search={search}
        onSearch={onSearch}
        today={todayIn(household.timezone, openedAt)}
        categories={{ items: categories.data?.items ?? [], ready: categories.isSuccess }}
        members={{ items: members.data?.items ?? [], ready: members.isSuccess }}
        tags={{ items: tags.data?.items ?? [], ready: tags.isSuccess }}
        originIds={originIds}
        moduleName={moduleName}
      />

      {/* Siempre montado: un lector de pantalla solo anuncia lo que cambia dentro de una región que ya existía. */}
      <output className="block text-sm text-muted">
        {summary && currency && timeline.length > 0 ? <span data-testid="expenses-summary">{t("expenses.home.summary", { count: summary.count, total: money(summary.totalCents, currency) })}</span> : null}
        {list.isSuccess && timeline.length === 0 ? <span data-testid="expenses-empty">{filtered ? t("expenses.home.emptyFiltered") : t("expenses.home.empty")}</span> : null}
      </output>

      {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {list.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.home.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void list.refetch()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      <ul className="flex flex-col gap-2" data-testid="expenses-list">
        {timeline.map((entry) =>
          entry.kind === "expense" ? (
            <ExpenseRow key={entry.expense.id} householdId={household.id} expense={entry.expense} category={categoryById.get(entry.expense.categoryId)} payer={nameById.get(entry.expense.paidByMemberId)} />
          ) : (
            <SettlementRow key={entry.settlement.id} householdId={household.id} settlement={entry.settlement} sentence={sentence(entry.settlement)} />
          ),
        )}
      </ul>
      {list.hasNextPage ? (
        <Button variant="secondary" className="self-center" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          {t("expenses.home.more")}
        </Button>
      ) : null}
    </div>
  );
}
