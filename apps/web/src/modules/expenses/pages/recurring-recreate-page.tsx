import { useState } from "react";
import { useTranslations } from "use-intl";
import { useRecurringSeriesItem } from "@fogarr/module-expenses/client/use-recurring";
import type { RecurringSeries } from "@fogarr/module-expenses/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { ExpenseForm } from "../components/expense-form";
import { SettlingNotice } from "../components/settling-notice";

/**
 * «Terminar y crear otra igual» (`/expenses/recurring/{seriesId}/recreate`, RF-GAS-51 CA12,
 * decisión D9). Sirve para mover la próxima fecha, que al editar no cambia (RF-GAS-52): el
 * formulario de alta se abre con su contenido y su regla, y la próxima fecha pendiente como primera fecha. Al guardar, el
 * servidor termina la serie y crea la nueva en una sola transacción; si se cancela, no cambia
 * nada. La serie se fija al abrir: volver a leerla no borra lo tecleado.
 */
export function RecurringRecreatePage({ household, seriesId, onDone }: { household: HouseholdView; seriesId: string; onDone(): void }) {
  const t = useTranslations();
  const query = useRecurringSeriesItem(household.id, seriesId);
  const [opened, setOpened] = useState<RecurringSeries | null>(null);
  if (opened === null && query.data && query.data.status !== "ENDED" && !query.data.awaitsImport) setOpened(query.data);
  const series = opened;

  return (
    <div className="flex flex-col gap-4" data-testid="recurring-recreate-page">
      <h1 className="text-xl font-bold">{t("expenses.recurring.recreateTitle")}</h1>
      <SettlingNotice household={household} />
      {query.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {query.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.recurring.notFound")}
          </p>
          <Button variant="secondary" className="self-start" onClick={onDone}>
            {t("expenses.recurring.title")}
          </Button>
        </Card>
      ) : null}
      {series === null && query.data && (query.data.status === "ENDED" || query.data.awaitsImport) ? (
        <Card>
          <p className="text-sm" data-testid="recurring-recreate-ended">
            {t(query.data.status === "ENDED" ? "expenses.recurring.recreateEnded" : "expenses.errors.SERIES_AWAITS_IMPORT")}
          </p>
          <Button variant="secondary" className="self-start" onClick={onDone}>
            {t("expenses.recurring.title")}
          </Button>
        </Card>
      ) : null}
      {series ? (
        <>
          <p className="text-sm text-muted">{t("expenses.recurring.recreateIntro", { name: series.description })}</p>
          <ExpenseForm household={household} replaces={series} onSaved={onDone} onSeriesSaved={onDone} onCancel={onDone} />
        </>
      ) : null}
    </div>
  );
}
