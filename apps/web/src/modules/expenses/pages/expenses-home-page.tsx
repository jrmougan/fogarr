import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { todayIn } from "@fogarr/core/lib/dates";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useExpenseList } from "@fogarr/module-expenses/client/use-expenses";
import { useTags } from "@fogarr/module-expenses/client/use-tags";
import { expenseFiltersFromSearch, isFilteredSearch } from "@fogarr/module-expenses/domain/expense-search";
import { EXPENSE_PERIODS, periodOf, periodRange, type ExpensePeriod } from "@fogarr/module-expenses/domain/periods";
import type { Category, Expense, ExpenseSearch, Settlement } from "@fogarr/module-expenses/domain/types";
import { can, type HouseholdView, type WebRegistry } from "@/core/household";
import { Button, Card, CheckboxField, SelectField, TextField } from "@/ui";
import { ColorDot } from "../components/color-dot";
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

function SearchBox({ initial, onSearch }: { initial: string; onSearch(q: string | undefined): void }) {
  const t = useTranslations();
  const [text, setText] = useState(initial);
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onSearch(text.trim() || undefined);
  }
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={submit} data-testid="expenses-search">
      <div className="min-w-40 flex-1">
        <TextField label={t("expenses.home.search")} type="search" value={text} onChange={(event) => setText(event.target.value)} maxLength={200} />
      </div>
      <Button type="submit" variant="secondary">
        {t("expenses.home.searchAction")}
      </Button>
    </form>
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

  const pages = list.data?.pages ?? [];
  const expenses = pages.flatMap((page) => page.items);
  const timeline = timelineOf(pages);
  const summary = pages[0]?.summary;
  const currency = expenses[0]?.currency;
  const categoryById = new Map((categories.data?.items ?? []).map((category) => [category.id, category]));
  const nameById = new Map((members.data?.items ?? []).map((member) => [member.id, member.displayName]));
  const filtered = isFilteredSearch(search);
  const writable = household.status === "ACTIVE" && can(household, "expenses.expense.create");
  const set = (patch: Partial<ExpenseSearch>) => onSearch({ ...search, ...patch });
  // Periodos rápidos (semana móvil, mes, año): rellenan el rango con «hoy» en la zona del hogar.
  const info = useHousehold(household.id);
  const [openedAt] = useState(() => new Date());
  const today = info.data ? todayIn(info.data.timezone, openedAt) : null;
  const period = today ? periodOf(search, today) : null;
  const periodValue = period ?? (search.from || search.to ? "range" : "");
  // Origen (RF-GAS-07): los módulos activos que pueden originar costes, más el ya elegido
  // aunque se haya desactivado (si no, no se vería qué filtro está puesto).
  const originIds = registry.descriptors.filter((descriptor) => descriptor.costs && household.modules.includes(descriptor.id)).map((descriptor): string => descriptor.id);
  if (search.origin && !originIds.includes(search.origin)) originIds.push(search.origin);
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

      <Card>
        {/* `key`: si la búsqueda cambia desde fuera (atrás, «Quitar filtros»), la caja parte del valor nuevo. */}
        <SearchBox key={search.q ?? ""} initial={search.q ?? ""} onSearch={(q) => set({ q })} />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <SelectField
            label={t("expenses.home.category")}
            value={search.category ?? ""}
            onChange={(event) => set({ category: event.target.value || undefined })}
            options={[{ value: "", label: t("expenses.home.all") }, ...(categories.data?.items ?? []).map((category) => ({ value: category.id, label: `${category.emoji} ${category.name}` }))]}
          />
          <SelectField
            label={t("expenses.home.payer")}
            value={search.payer ?? ""}
            onChange={(event) => set({ payer: event.target.value || undefined })}
            options={[{ value: "", label: t("expenses.home.all") }, ...(members.data?.items ?? []).map((member) => ({ value: member.id, label: member.displayName }))]}
          />
          {(tags.data?.items.length ?? 0) > 0 ? (
            <SelectField
              label={t("expenses.home.tag")}
              value={search.tag ?? ""}
              onChange={(event) => set({ tag: event.target.value || undefined })}
              options={[{ value: "", label: t("expenses.home.all") }, ...(tags.data?.items ?? []).map((tag) => ({ value: tag.id, label: tag.name }))]}
            />
          ) : null}
          {originIds.length > 0 ? (
            <SelectField
              label={t("expenses.home.origin")}
              value={search.origin ?? ""}
              onChange={(event) => set({ origin: event.target.value || undefined })}
              options={[{ value: "", label: t("expenses.home.originAll") }, ...originIds.map((id) => ({ value: id, label: moduleName(id) }))]}
            />
          ) : null}
          {today ? (
            <SelectField
              label={t("expenses.home.period")}
              value={periodValue}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "") set({ from: undefined, to: undefined });
                else if (value !== "range") set(periodRange(value as ExpensePeriod, today));
              }}
              options={[
                { value: "", label: t("expenses.home.all") },
                ...EXPENSE_PERIODS.map((value) => ({ value, label: t(`expenses.home.periods.${value}`) })),
                ...(periodValue === "range" ? [{ value: "range", label: t("expenses.home.periods.range") }] : []),
              ]}
            />
          ) : null}
          <TextField label={t("expenses.home.from")} type="date" value={search.from ?? ""} onChange={(event) => set({ from: event.target.value || undefined })} />
          <TextField label={t("expenses.home.to")} type="date" value={search.to ?? ""} onChange={(event) => set({ to: event.target.value || undefined })} />
        </div>
        <CheckboxField label={t("expenses.home.withReceipt")} checked={search.receipt === "yes"} onChange={(event) => set({ receipt: event.target.checked ? "yes" : undefined })} data-testid="filter-receipt" />
        {filtered ? (
          <Button variant="ghost" className="self-start" onClick={() => onSearch({})}>
            {t("expenses.home.clear")}
          </Button>
        ) : null}
      </Card>

      {summary && currency ? (
        <p className="text-sm text-muted" data-testid="expenses-summary">
          {t("expenses.home.summary", { count: summary.count, total: money(summary.totalCents, currency) })}
        </p>
      ) : null}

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
      {list.isSuccess && timeline.length === 0 ? (
        <p className="text-sm text-muted" data-testid="expenses-empty">
          {filtered ? t("expenses.home.emptyFiltered") : t("expenses.home.empty")}
        </p>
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
