import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { exportCsvPath } from "@fogarr/module-expenses/client/export-path";
import { apiUrl } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Card, CheckboxField, cn, TextField } from "@/ui";
import { ExpensesTabs } from "../components/expenses-tabs";

/**
 * Exportación CSV (RF-GAS-54): filtro de fechas y dos opciones. La descarga es un enlace del
 * mismo origen a la ruta del contrato: el navegador manda la cookie y el servidor decide (y
 * responde con `Content-Disposition: attachment`). Funciona también en hogares archivados.
 */
export function ExportPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [includeSettlements, setIncludeSettlements] = useState(false);
  const [bom, setBom] = useState(false);
  const shared = household.type !== "PERSONAL";
  const invalid = (from !== "" && !isPlainDate(from)) || (to !== "" && !isPlainDate(to)) || (from !== "" && to !== "" && from > to);
  const href = apiUrl(exportCsvPath(household.id, { from: from || undefined, to: to || undefined, includeSettlements: shared && includeSettlements, bom }));

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-export">
      <h1 className="text-xl font-bold">{t("expenses.export.title")}</h1>
      <ExpensesTabs household={household} />
      <Card>
        <p className="text-sm text-muted">{t("expenses.export.intro")}</p>
        <div className="flex flex-wrap gap-3">
          <div className="min-w-40 flex-1">
            <TextField label={t("expenses.export.from")} type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
          </div>
          <div className="min-w-40 flex-1">
            <TextField label={t("expenses.export.to")} type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
          </div>
        </div>
        {shared ? <CheckboxField label={t("expenses.export.includeSettlements")} description={t("expenses.export.includeSettlementsHint")} checked={includeSettlements} onChange={(event) => setIncludeSettlements(event.target.checked)} /> : null}
        <CheckboxField label={t("expenses.export.bom")} description={t("expenses.export.bomHint")} checked={bom} onChange={(event) => setBom(event.target.checked)} />
        {invalid ? (
          <p role="alert" className="text-sm text-danger">
            {t("expenses.export.invalidRange")}
          </p>
        ) : (
          <a
            href={href}
            download
            data-testid="export-download"
            className={cn("inline-flex min-h-11 items-center self-start rounded-card bg-primary px-4 font-medium text-on-primary hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary")}
          >
            {t("expenses.export.download")}
          </a>
        )}
        <p className="text-xs text-muted">{t("expenses.export.formulaNote")}</p>
      </Card>
    </div>
  );
}
