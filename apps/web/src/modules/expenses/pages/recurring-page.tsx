import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useEndRecurringSeries, useRecurringSeries } from "@fogarr/module-expenses/client/use-recurring";
import { EXPENSE_RECURRING_FAILURES, EXPENSE_RECURRING_STATUSES } from "@fogarr/module-expenses/domain/recurring";
import type { RecurringSeries } from "@fogarr/module-expenses/domain/types";
import { errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";
import { ExpensesTabs } from "../components/expenses-tabs";
import { useMoney } from "../components/use-money";
import { useRecurrenceLabel } from "../components/use-recurrence-label";

const KNOWN_STATUSES: readonly string[] = EXPENSE_RECURRING_STATUSES;
const KNOWN_FAILURES: readonly string[] = EXPENSE_RECURRING_FAILURES;

/**
 * Gastos recurrentes del hogar (RF-GAS-51): cada serie con su importe, cada cuánto se repite
 * y su próxima fecha, «Terminar» y «Terminar y crear otra igual» (CA12). Una serie se crea al
 * registrar un gasto («Más opciones»).
 * Si fogarr no ha podido crear un gasto (quien paga ya no está, por ejemplo), la serie lo dice.
 */
export function RecurringPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const { money, date } = useMoney();
  const ruleLabel = useRecurrenceLabel();
  const list = useRecurringSeries(household.id);
  const members = useMembers(household.id, { includeInactive: true });
  const categories = useCategories(household.id);
  const end = useEndRecurringSeries();
  const [ending, setEnding] = useState<RecurringSeries | null>(null);
  const manages = household.status === "ACTIVE" && can(household, "expenses.recurring.manage");
  const recreates = manages && can(household, "expenses.expense.create");
  const name = (memberId: string) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? t("expenses.detail.unknownMember");
  const items = list.data?.items ?? [];
  const live = items.filter((series) => series.status !== "ENDED");
  const ended = items.filter((series) => series.status === "ENDED");
  const close = () => {
    setEnding(null);
    end.reset();
  };

  const row = (series: RecurringSeries) => {
    const category = categories.data?.items.find((item) => item.id === series.categoryId);
    const isEnded = series.status === "ENDED";
    return (
      <li key={series.id} className="flex flex-col gap-2 rounded-card border border-border p-3" data-series={series.description} data-status={series.status}>
        <div className="flex flex-wrap items-start gap-2">
          <span aria-hidden="true">{category?.emoji}</span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium break-words">{series.description}</span>
            <span className="block text-sm text-muted">
              {[ruleLabel(series.unit, series.every), isEnded ? t("expenses.recurring.since", { date: date(series.startDate) }) : t("expenses.recurring.next", { date: date(series.nextRunDate) }), t("expenses.recurring.paidBy", { name: name(series.paidByMemberId) })].join(" · ")}
            </span>
          </span>
          <span className="font-medium tabular-nums">{money(series.amountCents, series.currency)}</span>
        </div>
        {series.status !== "ACTIVE" ? (
          <p className="text-sm text-muted" data-testid="series-status">
            {KNOWN_STATUSES.includes(series.status) ? t(`expenses.recurring.status.${series.status}`) : t("expenses.recurring.status.unknown")}
          </p>
        ) : null}
        {series.failureCode ? (
          <p className="text-sm text-danger" data-testid="series-failure">
            {KNOWN_FAILURES.includes(series.failureCode) ? t(`expenses.recurring.failure.${series.failureCode}`) : t("expenses.recurring.failure.unknown")}
          </p>
        ) : null}
        {manages && !isEnded ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setEnding(series)} aria-label={t("expenses.recurring.endOf", { name: series.description })}>
              {t("expenses.recurring.end")}
            </Button>
            {/* Una serie no se edita en el MVP (RF-GAS-52, v1): se sustituye por otra (RF-GAS-51 CA12). */}
            {recreates ? (
              <Button variant="secondary" asChild>
                <Link to="/h/$householdId/expenses/recurring/$seriesId/recreate" params={{ householdId: household.id, seriesId: series.id }} aria-label={t("expenses.recurring.recreateOf", { name: series.description })}>
                  {t("expenses.recurring.recreate")}
                </Link>
              </Button>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-recurring">
      <h1 className="text-xl font-bold">{t("expenses.recurring.title")}</h1>
      <ExpensesTabs household={household} />
      {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {list.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.recurring.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void list.refetch()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {list.isSuccess && items.length === 0 ? (
        <p className="text-sm text-muted" data-testid="recurring-empty">
          {t("expenses.recurring.empty")}
        </p>
      ) : null}
      {live.length > 0 ? (
        <Card title={t("expenses.recurring.active")}>
          <ul className="flex flex-col gap-2" data-testid="recurring-list">
            {live.map(row)}
          </ul>
        </Card>
      ) : null}
      {ended.length > 0 ? (
        <Card title={t("expenses.recurring.ended")}>
          <ul className="flex flex-col gap-2" data-testid="recurring-ended">
            {ended.map(row)}
          </ul>
        </Card>
      ) : null}
      <ConfirmDialog
        open={ending !== null}
        title={t("expenses.recurring.endTitle", { name: ending?.description ?? "" })}
        confirmLabel={t("expenses.recurring.end")}
        cancelLabel={t("common.cancel")}
        danger
        pending={end.isPending}
        onCancel={close}
        onConfirm={() => {
          if (ending) end.mutate({ householdId: household.id, seriesId: ending.id }, { onSuccess: close });
        }}
      >
        <p>{t("expenses.recurring.endBody")}</p>
        {end.isError ? (
          <p role="alert" className="text-danger">
            {errorText(end.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
