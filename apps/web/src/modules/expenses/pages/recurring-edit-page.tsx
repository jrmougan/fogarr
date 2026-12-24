import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { todayIn } from "@fogarr/core/lib/dates";
import { useRecurringSeriesItem } from "@fogarr/module-expenses/client/use-recurring";
import { EXPENSE_RECURRING_UNITS, resumeDate } from "@fogarr/module-expenses/domain/recurring";
import type { RecurringSeries } from "@fogarr/module-expenses/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { ExpenseForm } from "../components/expense-form";
import { SettlingNotice } from "../components/settling-notice";
import { useMoney } from "../components/use-money";
import { NotWritable } from "./expense-form-pages";

/** Qué cambia y qué no al editar, con la próxima fecha: es lo primero que se lee. */
function EditIntro({ household, series }: { household: HouseholdView; series: RecurringSeries }) {
  const t = useTranslations();
  const { date } = useMoney();
  const [today] = useState(() => todayIn(household.timezone, new Date()));
  if (series.awaitsImport) return <>{t("expenses.recurring.fromKillbillEdit")}</>;
  if (series.status === "PAUSED") {
    const unit = EXPENSE_RECURRING_UNITS.find((known) => known === series.unit);
    const next = unit ? resumeDate({ ...series, unit }, today) : series.nextRunDate;
    return <>{next === null ? t("expenses.recurring.editIntroPastEnd") : t("expenses.recurring.editIntroPaused", { date: date(next) })}</>;
  }
  return <>{t(series.failureCode ? "expenses.recurring.editIntroOverdue" : "expenses.recurring.editIntro", { date: date(series.nextRunDate) })}</>;
}

/**
 * Editar una serie (`/expenses/recurring/{seriesId}/edit`, RF-GAS-52): cambia solo lo que aún no ha
 * creado. La serie se fija al abrir, con su versión: volver a leerla no borra lo tecleado, y si
 * cambió mientras tanto el servidor responde 409. Solo «Volver a cargar» abre la versión nueva.
 */
export function RecurringEditPage({ household, seriesId, onDone }: { household: HouseholdView; seriesId: string; onDone(): void }) {
  const t = useTranslations();
  const query = useRecurringSeriesItem(household.id, seriesId);
  const [opened, setOpened] = useState<{ series: RecurringSeries; count: number } | null>(null);
  const [reloadFailed, setReloadFailed] = useState(false);
  // Se espera a la lectura en curso: abrir con la copia guardada daría un 409 al guardar.
  if (opened === null && query.data && !query.isFetching && !query.isError) setOpened({ series: query.data, count: 0 });
  const series = opened?.series;
  const reload = async () => {
    setReloadFailed(false);
    const result = await query.refetch();
    if (result.isSuccess) setOpened((current) => ({ series: result.data, count: (current?.count ?? 0) + 1 }));
    else setReloadFailed(true);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="recurring-edit-page">
      <h1 className="text-xl font-bold">{t("expenses.recurring.editTitle")}</h1>
      <SettlingNotice household={household} />
      {!series && query.isFetching ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {!series && query.isError && !query.isFetching ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.recurring.notFound")}
          </p>
          <Button variant="secondary" className="self-start" onClick={onDone}>
            {t("expenses.recurring.title")}
          </Button>
        </Card>
      ) : null}
      {series?.status === "ENDED" ? (
        <Card>
          <p className="text-sm" data-testid="recurring-edit-ended">
            {t("expenses.recurring.editEnded")}
          </p>
          <Button variant="secondary" className="self-start" onClick={onDone}>
            {t("expenses.recurring.title")}
          </Button>
        </Card>
      ) : null}
      {series && series.status !== "ENDED" && household.status !== "ACTIVE" ? <NotWritable onDone={onDone} /> : null}
      {series && series.status !== "ENDED" && household.status === "ACTIVE" ? (
        <>
          <p className="text-sm text-muted" data-testid="recurring-edit-intro">
            <EditIntro household={household} series={series} />
          </p>
          {can(household, "expenses.expense.create") && !series.awaitsImport ? (
            <p className="text-sm text-muted">
              {t("expenses.recurring.editMoveDate")}{" "}
              <Link to="/h/$householdId/expenses/recurring/$seriesId/recreate" params={{ householdId: household.id, seriesId }} className="text-primary underline" data-testid="recurring-edit-recreate">
                {t("expenses.recurring.recreate")}
              </Link>
            </p>
          ) : null}
          <ExpenseForm key={opened?.count} household={household} edits={series} onSaved={onDone} onSeriesSaved={onDone} onCancel={onDone} onReload={() => void reload()} />
          {reloadFailed ? (
            <p role="alert" className="text-sm text-danger">
              {t("expenses.recurring.reloadError")}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
