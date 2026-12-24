import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { todayIn } from "@fogarr/core/lib/dates";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useEndRecurringSeries, usePauseRecurringSeries, useRecurringSeries, useResumeRecurringSeries } from "@fogarr/module-expenses/client/use-recurring";
import { EXPENSE_RECURRING_FAILURES, EXPENSE_RECURRING_STATUSES } from "@fogarr/module-expenses/domain/recurring";
import type { RecurringSeries } from "@fogarr/module-expenses/domain/types";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";
import { ExpensesTabs } from "../components/expenses-tabs";
import { useMoney } from "../components/use-money";
import { useRecurrenceLabel } from "../components/use-recurrence-label";

const KNOWN_STATUSES: readonly string[] = EXPENSE_RECURRING_STATUSES;
const KNOWN_FAILURES: readonly string[] = EXPENSE_RECURRING_FAILURES;

/**
 * Gastos recurrentes del hogar (RF-GAS-51 y 52): cada serie con su importe, cada cuánto se repite,
 * su próxima fecha y la de fin. A la vista, «Editar» y «Pausar» o «Reanudar»; en «Más opciones»,
 * «Terminar» y «Terminar y crear otra igual» (CA12). Una serie se crea al registrar un gasto.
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
  const pause = usePauseRecurringSeries();
  const resume = useResumeRecurringSeries();
  const [ending, setEnding] = useState<RecurringSeries | null>(null);
  const [pausing, setPausing] = useState<RecurringSeries | null>(null);
  const [today] = useState(() => todayIn(household.timezone, new Date()));
  /** Lo último que se ha hecho, para un lector de pantalla. */
  const [announcement, setAnnouncement] = useState("");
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
  const closePause = () => {
    setPausing(null);
    pause.reset();
  };
  const confirmPause = (series: RecurringSeries) => {
    resume.reset();
    pause.mutate(
      { householdId: household.id, seriesId: series.id },
      {
        onSuccess: (saved) => {
          closePause();
          setAnnouncement(t("expenses.recurring.paused", { name: saved.description }));
        },
      },
    );
  };
  // Sin confirmación: reanudar no pierde nada. El botón no se desactiva mientras tanto, para que conserve el foco.
  const resumeSeries = (series: RecurringSeries) => {
    if (resume.isPending) return;
    setAnnouncement("");
    resume.mutate(
      { householdId: household.id, seriesId: series.id },
      {
        onSuccess: (saved) =>
          setAnnouncement(saved.awaitsImport ? t("expenses.recurring.fromKillbillResumed", { name: saved.description }) : t("expenses.recurring.resumed", { name: saved.description, date: date(saved.nextRunDate) })),
      },
    );
  };
  /** Cuándo toca. En pausa no se dice ninguna próxima fecha: no se va a crear. Tampoco una pasada de las que crea killbill: ya la habrá creado allí. */
  const when = (series: RecurringSeries): string[] => {
    if (series.status === "ENDED") return [t("expenses.recurring.since", { date: date(series.startDate) })];
    const next = series.status === "PAUSED" || (series.awaitsImport && series.nextRunDate < today) ? [] : [t(series.failureCode ? "expenses.recurring.overdue" : "expenses.recurring.next", { date: date(series.nextRunDate) })];
    return series.endDate ? [...next, t("expenses.recurring.until", { date: date(series.endDate) })] : next;
  };

  const row = (series: RecurringSeries) => {
    const category = categories.data?.items.find((item) => item.id === series.categoryId);
    const isEnded = series.status === "ENDED";
    const isPaused = series.status === "PAUSED";
    return (
      <li key={series.id} className="flex flex-col gap-2 rounded-card border border-border p-3" data-series={series.description} data-status={series.status}>
        <div className="flex flex-wrap items-start gap-2">
          <span aria-hidden="true">{category?.emoji}</span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium break-words">{series.description}</span>
            <span className="block text-sm text-muted">
              {[ruleLabel(series.unit, series.every), ...when(series), t("expenses.recurring.paidBy", { name: name(series.paidByMemberId) })].join(" · ")}
            </span>
          </span>
          <span className="font-medium tabular-nums">{money(series.amountCents, series.currency)}</span>
        </div>
        {series.awaitsImport && !isEnded ? (
          <p className="text-sm text-muted" data-testid="series-from-killbill">
            {t(isPaused ? "expenses.recurring.fromKillbillPaused" : "expenses.recurring.fromKillbill")}
          </p>
        ) : null}
        {series.status !== "ACTIVE" && !(series.awaitsImport && isPaused) ? (
          <p className="text-sm text-muted" data-testid="series-status">
            {isPaused ? t("expenses.recurring.pausedHint") : KNOWN_STATUSES.includes(series.status) ? t(`expenses.recurring.status.${series.status}`) : t("expenses.recurring.status.unknown")}
          </p>
        ) : null}
        {series.failureCode ? (
          <p className="text-sm text-danger" data-testid="series-failure">
            {KNOWN_FAILURES.includes(series.failureCode) ? t(`expenses.recurring.failure.${series.failureCode}`) : t("expenses.recurring.failure.unknown")}
          </p>
        ) : null}
        {manages && !isEnded ? (
          <>
            <div className="flex flex-wrap gap-2">
              {/* Atascada, «Editar» es lo que la arregla: se destaca. */}
              <Button variant={series.failureCode ? "primary" : "secondary"} asChild>
                <Link to="/h/$householdId/expenses/recurring/$seriesId/edit" params={{ householdId: household.id, seriesId: series.id }} aria-label={t("expenses.recurring.editOf", { name: series.description })}>
                  {t("expenses.recurring.edit")}
                </Link>
              </Button>
              {/* El mismo botón cambia de texto: al pausar o reanudar, el foco no se pierde. */}
              {isPaused || series.status === "ACTIVE" ? (
                <Button
                  variant="secondary"
                  aria-disabled={isPaused && resume.isPending ? true : undefined}
                  aria-label={t(isPaused ? "expenses.recurring.resumeOf" : "expenses.recurring.pauseOf", { name: series.description })}
                  onClick={() => (isPaused ? resumeSeries(series) : setPausing(series))}
                >
                  {t(isPaused ? "expenses.recurring.resume" : "expenses.recurring.pause")}
                </Button>
              ) : null}
            </div>
            {resume.isError && resume.variables.seriesId === series.id ? (
              <p role="alert" className="text-sm text-danger" data-testid="series-resume-error">
                {failureText(resume.error, t)}
              </p>
            ) : null}
            <details className="text-sm" data-testid="series-more">
              <summary aria-label={t("expenses.recurring.moreActionsOf", { name: series.description })} className="min-h-11 cursor-pointer content-center text-primary focus-visible:outline-2 focus-visible:outline-primary">
                {t("expenses.recurring.moreActions")}
              </summary>
              <div className="flex flex-wrap gap-2 pt-1">
                {/* Sirve para mover la próxima fecha, que al editar no cambia (RF-GAS-51 CA12). */}
                {recreates && !series.awaitsImport ? (
                  <Button variant="secondary" asChild>
                    <Link to="/h/$householdId/expenses/recurring/$seriesId/recreate" params={{ householdId: household.id, seriesId: series.id }} aria-label={t("expenses.recurring.recreateOf", { name: series.description })}>
                      {t("expenses.recurring.recreate")}
                    </Link>
                  </Button>
                ) : null}
                <Button variant="secondary" onClick={() => setEnding(series)} aria-label={t("expenses.recurring.endOf", { name: series.description })}>
                  {t("expenses.recurring.end")}
                </Button>
              </div>
            </details>
          </>
        ) : null}
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-recurring">
      <h1 className="text-xl font-bold">{t("expenses.recurring.title")}</h1>
      <ExpensesTabs household={household} />
      <p aria-live="polite" className="sr-only" data-testid="recurring-announcement">
        {announcement}
      </p>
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
        open={pausing !== null}
        title={t("expenses.recurring.pauseTitle", { name: pausing?.description ?? "" })}
        confirmLabel={t("expenses.recurring.pause")}
        cancelLabel={t("common.cancel")}
        pending={pause.isPending}
        onCancel={closePause}
        onConfirm={() => {
          if (pausing) confirmPause(pausing);
        }}
      >
        <p>{t(pausing?.awaitsImport ? "expenses.recurring.fromKillbillPause" : "expenses.recurring.pauseBody")}</p>
        {pausing && !pausing.awaitsImport && pausing.nextRunDate < today ? <p>{t("expenses.recurring.pauseOverdue", { date: date(pausing.nextRunDate) })}</p> : null}
        {pause.isError ? (
          <p role="alert" className="text-danger">
            {failureText(pause.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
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
        <p>{t(ending?.awaitsImport ? "expenses.recurring.fromKillbillEnd" : "expenses.recurring.endBody")}</p>
        {end.isError ? (
          <p role="alert" className="text-danger">
            {failureText(end.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
