import { useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { useBudgets, useRemoveBudget, useSetBudget } from "@fogarr/module-expenses/client/use-budgets";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { addMonths, BUDGET_STATUSES, budgetProgress } from "@fogarr/module-expenses/domain/budgets";
import { MAX_AMOUNT_CENTS } from "@fogarr/module-expenses/domain/splits";
import { formatAmountInput, parseAmount } from "@fogarr/module-expenses/domain/split-draft";
import type { BudgetItem, Category } from "@fogarr/module-expenses/domain/types";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, cn, ConfirmDialog, ProgressBar, TextField, type ProgressTone } from "@/ui";
import { ExpensesTabs } from "../components/expenses-tabs";
import { useMoney } from "../components/use-money";

const KNOWN_STATUSES: readonly string[] = BUDGET_STATUSES;
// El semáforo no depende solo del color: cada estado lleva además su símbolo y su texto.
const STATUS_MARK: Record<string, string> = { OK: "✓", WARNING: "!", OVER: "✕" };
const STATUS_TEXT: Record<string, string> = { OK: "text-success", WARNING: "text-primary", OVER: "text-danger" };
const STATUS_BAR: Record<string, ProgressTone> = { OK: "success", WARNING: "primary", OVER: "danger" };

/** Límite mensual de una categoría: un importe y «Guardar». */
function BudgetForm({ label, initialCents, hint, pending, error, onSubmit, onCancel }: { label: string; initialCents: number | null; hint: string; pending: boolean; error: unknown; onSubmit(amountCents: number): void; onCancel(): void }) {
  const t = useTranslations();
  const { decimal } = useMoney();
  const [text, setText] = useState(initialCents === null ? "" : formatAmountInput(initialCents, decimal));
  const parsed = text.trim() === "" ? null : parseAmount(text);
  const amountCents = parsed !== null && parsed > 0 && parsed <= MAX_AMOUNT_CENTS ? parsed : null;
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!pending && amountCents !== null) onSubmit(amountCents);
  }
  return (
    <form className="flex w-full flex-col gap-2" onSubmit={submit} data-testid="budget-form">
      <TextField label={label} hint={hint} value={text} inputMode="decimal" required onChange={(event) => setText(event.target.value)} />
      {text.trim() !== "" && amountCents === null ? (
        <p role="alert" className="text-sm text-danger">
          {t("expenses.budgets.amountInvalid")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(error, t)}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || amountCents === null}>
          {t("common.save")}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={pending}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

/**
 * «Quién ha gastado» (RF-GAS-50 CA1): la parte de cada miembro en lo gastado. No sale si nadie
 * tiene parte ni con un servidor antiguo, que no manda `members`.
 */
function BudgetMembers({ item, category, name, amount }: { item: BudgetItem; category: string; name(memberId: string): string; amount(cents: number): string }) {
  const t = useTranslations();
  if (!item.members || item.members.length === 0) return null;
  const share = (cents: number) => {
    const percent = item.spentCents > 0 ? Math.round((cents * 100) / item.spentCents) : 0;
    return percent === 0 && cents > 0 ? t("expenses.budgets.memberShareSmall") : t("expenses.budgets.memberShare", { percent });
  };
  return (
    <details className="text-sm" data-testid="budget-members">
      <summary aria-label={t("expenses.budgets.membersOf", { name: category })} className="min-h-11 cursor-pointer content-center text-primary focus-visible:outline-2 focus-visible:outline-primary">
        {t("expenses.budgets.members")}
      </summary>
      <p className="text-muted">{t("expenses.budgets.membersHint")}</p>
      <ul className="flex flex-col">
        {item.members.map((member) => (
          <li key={member.memberId} className="flex items-baseline gap-3 border-b border-border py-2 last:border-0" data-member={name(member.memberId)}>
            <span className="min-w-0 flex-1 break-words">{name(member.memberId)}</span>
            <span className="text-muted tabular-nums">{share(member.shareCents)}</span>
            <span className="font-medium whitespace-nowrap tabular-nums">{amount(member.shareCents)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Presupuestos por categoría (RF-GAS-48, RF-GAS-49): el mes elegido con sus flechas, cada
 * categoría con presupuesto (lo gastado, el límite, el porcentaje y su barra) y el resto en
 * «Sin presupuesto». Se fijan y se cambian desde el mes en curso en adelante; los meses
 * pasados son histórico. Los permisos solo ocultan botones: decide el servidor.
 */
export function BudgetsPage({ household, month, onMonth }: { household: HouseholdView; month: string | undefined; onMonth(month: string | undefined): void }) {
  const t = useTranslations();
  const locale = useLocale();
  const { money } = useMoney();
  const detail = useHousehold(household.id);
  const budgets = useBudgets(household.id, month);
  const categories = useCategories(household.id);
  // También quien salió del hogar: pudo gastar este mes.
  const members = useMembers(household.id, { includeInactive: true });
  const memberName = (memberId: string) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? t("expenses.detail.unknownMember");
  // Se espera a los nombres para pintar todo a la vez: si llegaran después, la lista saltaría.
  const waitsMembers = household.type !== "PERSONAL" && members.isPending;
  const set = useSetBudget();
  const remove = useRemoveBudget();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Category | null>(null);

  const data = budgets.data;
  const currency = detail.data?.currency ?? "EUR";
  const byId = new Map((categories.data?.items ?? []).map((category) => [category.id, category]));
  const shown = data?.month ?? month;
  const isCurrent = data ? data.month === data.currentMonth : false;
  const manages = household.status === "ACTIVE" && can(household, "expenses.budget.manage");
  // Los meses pasados no se tocan; quitar solo tiene sentido en el mes en curso (cierra desde él).
  const editable = manages && data !== undefined && data.month >= data.currentMonth;
  const monthName = (value: string) => {
    const [year, monthNumber] = value.split("-").map(Number);
    return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1, 1)));
  };
  const go = (next: string) => {
    setEditing(null);
    set.reset();
    onMonth(data && next === data.currentMonth ? undefined : next);
  };
  const save = (categoryId: string, amountCents: number) => {
    if (!data) return;
    set.mutate({ householdId: household.id, categoryId, amountCents, fromMonth: data.month }, { onSuccess: () => setEditing(null) });
  };
  const closeEdit = () => {
    setEditing(null);
    set.reset();
  };
  const closeRemove = () => {
    setRemoving(null);
    remove.reset();
  };
  const startEdit = (categoryId: string) => {
    set.reset();
    setEditing(categoryId);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-budgets">
      <h1 className="text-xl font-bold">{t("expenses.budgets.title")}</h1>
      <ExpensesTabs household={household} />
      {shown ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="budget-month-nav">
          <Button variant="secondary" aria-label={t("expenses.budgets.previousMonth")} onClick={() => go(addMonths(shown, -1))}>
            ←
          </Button>
          <h2 className="min-w-40 flex-1 text-center text-lg font-medium first-letter:uppercase sm:flex-none" aria-live="polite" data-testid="budget-month" data-month={shown}>
            {monthName(shown)}
          </h2>
          <Button variant="secondary" aria-label={t("expenses.budgets.nextMonth")} onClick={() => go(addMonths(shown, 1))}>
            →
          </Button>
          {data && !isCurrent ? (
            <Button variant="ghost" onClick={() => go(data.currentMonth)}>
              {t("expenses.budgets.currentMonth")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {budgets.isPending || waitsMembers ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {budgets.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.budgets.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void budgets.refetch()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {data && !waitsMembers ? (
        <>
          {manages && data.month < data.currentMonth ? <p className="text-sm text-muted">{t("expenses.budgets.pastMonth")}</p> : null}
          <Card>
            {data.items.length === 0 ? (
              <p className="text-sm text-muted" data-testid="budgets-empty">
                {t("expenses.budgets.empty")}
              </p>
            ) : null}
            <ul className="flex flex-col gap-3" data-testid="budgets-list">
              {data.items.map((item) => {
                const category = byId.get(item.budget.categoryId);
                const name = category?.name ?? "—";
                const status = KNOWN_STATUSES.includes(item.status) ? item.status : null;
                const { barPercent } = budgetProgress(item.spentCents, item.budget.amountCents);
                return (
                  <li key={item.budget.id} className="flex flex-col gap-2 rounded-card border border-border p-3" data-budget={name} data-status={item.status}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span aria-hidden="true">{category?.emoji}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                      <span className={cn("text-sm font-medium tabular-nums", status ? STATUS_TEXT[status] : "text-muted")} data-testid="budget-percent">
                        <span aria-hidden="true">{status ? STATUS_MARK[status] : "?"} </span>
                        {t("expenses.budgets.percent", { percent: item.percentage })}
                      </span>
                    </div>
                    <ProgressBar className="h-3" tone={status ? STATUS_BAR[status] : "primary"} value={barPercent} max={100} aria-label={t("expenses.budgets.progressOf", { name })} />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="tabular-nums" data-testid="budget-spent">
                        {t("expenses.budgets.spentOf", { spent: money(item.spentCents, currency), limit: money(item.budget.amountCents, currency) })}
                      </span>
                      <span className={status ? STATUS_TEXT[status] : "text-muted"} data-testid="budget-status">
                        {status ? t(`expenses.budgets.status.${status}`) : t("expenses.budgets.unknownStatus")}
                      </span>
                    </div>
                    {/* En el hogar personal todo es de su dueño (RF-GAS-03). */}
                    {household.type !== "PERSONAL" ? <BudgetMembers item={item} category={name} name={memberName} amount={(cents) => money(cents, currency)} /> : null}
                    {editing === item.budget.categoryId ? (
                      <BudgetForm
                        label={t("expenses.budgets.amount", { currency })}
                        hint={t("expenses.budgets.fromMonth", { month: monthName(data.month) })}
                        initialCents={item.budget.amountCents}
                        pending={set.isPending}
                        error={set.error}
                        onSubmit={(amountCents) => save(item.budget.categoryId, amountCents)}
                        onCancel={closeEdit}
                      />
                    ) : editable ? (
                      <div className="flex gap-1">
                        <Button variant="secondary" onClick={() => startEdit(item.budget.categoryId)} aria-label={t("expenses.budgets.editOf", { name })}>
                          {t("expenses.budgets.edit")}
                        </Button>
                        {isCurrent && category ? (
                          <Button variant="secondary" onClick={() => setRemoving(category)} aria-label={t("expenses.budgets.removeOf", { name })}>
                            {t("expenses.budgets.remove")}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Card>
          {data.unbudgeted.length > 0 ? (
            <Card title={t("expenses.budgets.unbudgeted")}>
              <ul className="flex flex-col gap-2" data-testid="unbudgeted-list">
                {data.unbudgeted.map((row) => {
                  const category = byId.get(row.categoryId);
                  const name = category?.name ?? "—";
                  return (
                    <li key={row.categoryId} className="flex flex-wrap items-center gap-2 rounded-card border border-border p-3" data-category={name}>
                      {editing === row.categoryId ? (
                        <BudgetForm
                          label={t("expenses.budgets.setOf", { name })}
                          hint={t("expenses.budgets.fromMonth", { month: monthName(data.month) })}
                          initialCents={null}
                            pending={set.isPending}
                          error={set.error}
                          onSubmit={(amountCents) => save(row.categoryId, amountCents)}
                          onCancel={closeEdit}
                        />
                      ) : (
                        <>
                          <span aria-hidden="true">{category?.emoji}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{name}</span>
                            <span className="block text-sm text-muted tabular-nums">{t("expenses.budgets.unbudgetedSpent", { spent: money(row.spentCents, currency) })}</span>
                          </span>
                          {editable ? (
                            <Button variant="secondary" onClick={() => startEdit(row.categoryId)} aria-label={t("expenses.budgets.setOf", { name })}>
                              {t("expenses.budgets.set")}
                            </Button>
                          ) : null}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          ) : null}
        </>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        title={t("expenses.budgets.removeTitle", { name: removing?.name ?? "" })}
        confirmLabel={t("expenses.budgets.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={closeRemove}
        onConfirm={() => {
          if (removing) remove.mutate({ householdId: household.id, categoryId: removing.id }, { onSuccess: closeRemove });
        }}
      >
        <p>{t("expenses.budgets.removeBody", { month: data ? monthName(data.currentMonth) : "" })}</p>
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {failureText(remove.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
