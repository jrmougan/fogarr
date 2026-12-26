import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { activeExpenseFilters, isFilteredSearch, withoutExpenseFilter, type ExpenseFilterKind } from "@fogarr/module-expenses/domain/expense-search";
import { EXPENSE_PERIODS, periodOf, periodRange, type ExpensePeriod } from "@fogarr/module-expenses/domain/periods";
import type { ExpenseSearch } from "@fogarr/module-expenses/domain/types";
import { Button, Card, CheckboxField, cn, Icon, SelectField, TextField } from "@/ui";
import { useMoney } from "./use-money";

type Options = ReadonlyArray<{ value: string; label: string }>;

/** Lista con la que se elige o se nombra un filtro; `ready` distingue «ya no existe» de «aún no ha llegado». */
interface Source<Item> {
  items: readonly Item[];
  ready: boolean;
}

export interface ExpenseFiltersProps {
  search: ExpenseSearch;
  onSearch(search: ExpenseSearch): void;
  /** «Hoy» en la zona del hogar, para los periodos rápidos. */
  today: PlainDate;
  categories: Source<{ id: string; name: string; emoji: string }>;
  members: Source<{ id: string; displayName: string }>;
  tags: Source<{ id: string; name: string }>;
  originIds: readonly string[];
  moduleName(moduleId: string): string;
}

function SearchBox({ value, onSearch }: { value: string; onSearch(q: string | undefined): void }) {
  const t = useTranslations();
  const [text, setText] = useState(value);
  // Si la búsqueda cambia desde fuera (atrás, «Quitar filtros»), la caja la sigue. Sin `key`:
  // volver a montarla perdería el foco de quien acaba de buscar.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value);
  }
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onSearch(text.trim() || undefined);
  }
  return (
    <form className="flex w-full items-end gap-2 lg:w-auto lg:flex-1" onSubmit={submit} data-testid="expenses-search">
      <div className="min-w-0 flex-1">
        <TextField label={t("expenses.home.search")} type="search" value={text} onChange={(event) => setText(event.target.value)} maxLength={200} />
      </div>
      <Button type="submit" variant="secondary">
        {t("expenses.home.searchAction")}
      </Button>
    </form>
  );
}

/** Las opciones con el valor puesto siempre entre ellas: si no, el desplegable diría «Todas» con un filtro activo. */
function withCurrent(options: Options, value: string | undefined, label: string): Options {
  return value === undefined || options.some((option) => option.value === value) ? options : [...options, { value, label }];
}

/**
 * Búsqueda y filtros del inicio de Gastos (RF-GAS-07 CA5). Plegados siempre al entrar: por
 * debajo de `lg` no queda ningún campo de filtro a la vista; desde `lg`, categoría, pagador
 * y periodo están siempre y el botón despliega el resto. Una sola copia de cada campo.
 */
export function ExpenseFilters({ search, onSearch, today, categories, members, tags, originIds, moduleName }: ExpenseFiltersProps) {
  const t = useTranslations();
  const { date } = useMoney();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const moreId = useId();
  const active = activeExpenseFilters(search);
  const period = periodOf(search, today);
  const periodValue = period ?? (active.includes("dates") ? "range" : "");
  const set = (patch: Partial<ExpenseSearch>) => onSearch({ ...search, ...patch });

  const nameOf = (source: { ready: boolean }, name: string | undefined) => name ?? t(source.ready ? "expenses.home.filters.unknown" : "expenses.home.filters.loading");
  const categoryName = nameOf(categories, categories.items.find((item) => item.id === search.category)?.name);
  const payerName = nameOf(members, members.items.find((item) => item.id === search.payer)?.displayName);
  const tagName = nameOf(tags, tags.items.find((item) => item.id === search.tag)?.name);

  function datesText(): string {
    if (period) return t(`expenses.home.periods.${period}`);
    if (search.from && search.to) return t("expenses.home.filters.between", { from: date(search.from), to: date(search.to) });
    return search.from ? t("expenses.home.filters.since", { date: date(search.from) }) : t("expenses.home.filters.until", { date: date(search.to ?? "") });
  }

  function chipText(kind: ExpenseFilterKind): string {
    const chip = (label: string, value: string) => t("expenses.home.filters.chip", { label, value });
    switch (kind) {
      case "category":
        return chip(t("expenses.home.category"), categoryName);
      case "payer":
        return chip(t("expenses.home.payer"), payerName);
      case "dates":
        return chip(t("expenses.home.period"), datesText());
      case "tag":
        return chip(t("expenses.home.tag"), tagName);
      case "origin":
        return chip(t("expenses.home.origin"), moduleName(search.origin ?? ""));
      case "receipt":
        return t("expenses.home.withReceipt");
    }
  }

  /** El botón que se acaba de pulsar desaparece: el foco pasa a «Filtros», que siempre está. */
  function clear(next: ExpenseSearch): void {
    toggle.current?.focus();
    onSearch(next);
  }

  const all = { value: "", label: t("expenses.home.all") };
  const originOptions = withCurrent(originIds.map((id) => ({ value: id, label: moduleName(id) })), search.origin, moduleName(search.origin ?? ""));

  return (
    <Card>
      <div className="flex flex-wrap items-end gap-2">
        <SearchBox value={search.q ?? ""} onSearch={(q) => set({ q })} />
        <Button ref={toggle} variant="secondary" aria-expanded={open} aria-controls={moreId} onClick={() => setOpen((value) => !value)} data-testid="filters-toggle">
          <span className="lg:hidden">{t("expenses.home.filters.toggle")}</span>
          <span className="hidden lg:inline">{t("expenses.home.filters.toggleMore")}</span>
          {active.length > 0 ? (
            <>
              <span aria-hidden="true" className="min-w-6 rounded-full bg-primary px-1.5 text-center text-on-primary tabular-nums" data-testid="filters-count">
                {active.length}
              </span>
              <span className="sr-only">{t("expenses.home.filters.activeCount", { count: active.length })}</span>
            </>
          ) : null}
          <Icon name={open ? "ChevronUp" : "ChevronDown"} size={16} />
        </Button>
      </div>

      <div className={cn(open ? "grid" : "hidden", "grid-cols-1 gap-2 sm:grid-cols-2 lg:grid lg:grid-cols-3")}>
        <SelectField
          label={t("expenses.home.category")}
          value={search.category ?? ""}
          onChange={(event) => set({ category: event.target.value || undefined })}
          options={withCurrent([all, ...categories.items.map((item) => ({ value: item.id, label: `${item.emoji} ${item.name}` }))], search.category, categoryName)}
        />
        <SelectField
          label={t("expenses.home.payer")}
          value={search.payer ?? ""}
          onChange={(event) => set({ payer: event.target.value || undefined })}
          options={withCurrent([all, ...members.items.map((item) => ({ value: item.id, label: item.displayName }))], search.payer, payerName)}
        />
        <SelectField
          label={t("expenses.home.period")}
          value={periodValue}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "") set({ from: undefined, to: undefined });
            else if (value !== "range") set(periodRange(value as ExpensePeriod, today));
          }}
          options={[
            all,
            ...EXPENSE_PERIODS.map((value) => ({ value, label: t(`expenses.home.periods.${value}`) })),
            ...(periodValue === "range" ? [{ value: "range", label: t("expenses.home.periods.range") }] : []),
          ]}
        />
        <div id={moreId} className={open ? "contents" : "hidden"} data-testid="filters-more">
          {tags.items.length > 0 || search.tag ? (
            <SelectField
              label={t("expenses.home.tag")}
              value={search.tag ?? ""}
              onChange={(event) => set({ tag: event.target.value || undefined })}
              options={withCurrent([all, ...tags.items.map((item) => ({ value: item.id, label: item.name }))], search.tag, tagName)}
            />
          ) : null}
          {originOptions.length > 0 ? (
            <SelectField
              label={t("expenses.home.origin")}
              value={search.origin ?? ""}
              onChange={(event) => set({ origin: event.target.value || undefined })}
              options={[{ value: "", label: t("expenses.home.originAll") }, ...originOptions]}
            />
          ) : null}
          <TextField label={t("expenses.home.from")} type="date" value={search.from ?? ""} onChange={(event) => set({ from: event.target.value || undefined })} />
          <TextField label={t("expenses.home.to")} type="date" value={search.to ?? ""} onChange={(event) => set({ to: event.target.value || undefined })} />
          <CheckboxField className="self-end" label={t("expenses.home.withReceipt")} checked={search.receipt === "yes"} onChange={(event) => set({ receipt: event.target.checked ? "yes" : undefined })} data-testid="filter-receipt" />
        </div>
      </div>

      {isFilteredSearch(search) ? (
        <fieldset aria-label={t("expenses.home.filters.active")} className="flex min-w-0 flex-wrap items-center gap-2" data-testid="filters-active">
          {active.map((kind) => {
            const text = chipText(kind);
            return (
              <Button
                key={kind}
                variant="secondary"
                className="max-w-full min-w-0 px-3"
                aria-label={t("expenses.home.filters.remove", { filter: text })}
                title={text}
                onClick={() => clear(withoutExpenseFilter(search, kind))}
                data-filter={kind}
              >
                <span className="min-w-0 truncate">{text}</span>
                <Icon name="X" size={16} className="shrink-0" />
              </Button>
            );
          })}
          <Button variant="ghost" onClick={() => clear({})}>
            {t("expenses.home.clear")}
          </Button>
        </fieldset>
      ) : null}
    </Card>
  );
}
