import { useTranslations } from "use-intl";
import { useCostReport } from "@fogarr/module-maintenance/client/use-reports";
import { COST_REPORT_GROUPS, type CostReport, type CostReportGroup } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, SelectField, TextField } from "@/ui";
import { downloadCsv, toCsv } from "../components/csv";
import { TabbedPage } from "../components/page";
import { PropertySelector, usePropertyScope } from "../components/property-scope";
import { EmptyState, Loaded, useFormat } from "../components/shared";
import { compact, type ReportSearch } from "./search";

function Report({ report, groupBy, range }: { report: CostReport; groupBy: CostReportGroup; range: string }) {
  const t = useTranslations();
  const { money } = useFormat();
  const amount = (cents: number) => money(cents, report.currency);
  if (report.rows.length === 0) return <EmptyState text={t("maintenance.reports.empty")} testId="report-empty" />;
  const heads = [t("maintenance.reports.interventions"), t("maintenance.reports.bills"), t("maintenance.reports.allocated"), t("maintenance.reports.total")];
  const group = t(`maintenance.reports.group.${groupBy}`);

  function exportCsv(): void {
    const header = [group, ...heads.map((head) => `${head} (${report.currency})`)];
    const rows = report.rows.map((row) => ({ label: row.label, cents: [row.interventionsCents, row.billsCents, row.allocatedCents ?? 0, row.totalCents] }));
    downloadCsv(`${["mantenimiento", groupBy, range].filter(Boolean).join("-")}.csv`, toCsv(header, rows));
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium" data-testid="report-total">
          {t("maintenance.history.total", { amount: amount(report.totalCents) })}
        </p>
        <Button variant="secondary" onClick={exportCsv} data-testid="report-csv">
          {t("maintenance.reports.csv")}
        </Button>
      </div>
      {/* En un móvil la tabla se desplaza dentro de su caja, no la página. */}
      <div className="overflow-x-auto rounded-card border border-border bg-surface px-3">
        <table className="w-full text-sm" data-testid="report-table">
          <thead>
            <tr className="text-muted">
              <th scope="col" className="py-2 pr-3 text-left font-normal">
                {group}
              </th>
              {heads.map((head) => (
                <th key={head} scope="col" className="py-2 pl-3 text-right font-normal">
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.rows.map((row, index) => (
              // La clave es nula en «sin elemento» o «sin categoría».
              <tr key={row.key ?? `none-${index}`} className="border-t border-border">
                <th scope="row" className="py-2 pr-3 text-left font-normal break-words">
                  {row.label}
                </th>
                <td className="py-2 pl-3 text-right tabular-nums">{amount(row.interventionsCents)}</td>
                <td className="py-2 pl-3 text-right tabular-nums">{amount(row.billsCents)}</td>
                <td className="py-2 pl-3 text-right tabular-nums">{amount(row.allocatedCents ?? 0)}</td>
                <td className="py-2 pl-3 text-right font-medium tabular-nums">{amount(row.totalCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Informe de costes (`/reports`, RF-MAN-42): por elemento, categoría, año o vivienda, entre dos fechas. */
export function CostReportPage({ household, search, onSearch }: { household: HouseholdView; search: ReportSearch; onSearch(next: ReportSearch): void }) {
  const t = useTranslations();
  const set = (patch: { [K in keyof ReportSearch]?: ReportSearch[K] | undefined | "" }) => onSearch(compact({ ...search, ...patch }) as ReportSearch);
  const scope = usePropertyScope(household, search.propertyId, (propertyId) => set({ propertyId }));
  const groupBy = search.groupBy ?? "asset";
  const reversed = Boolean(search.from && search.to && search.from > search.to);
  const report = useCostReport(
    household.id,
    {
      groupBy,
      ...(scope.propertyId ? { propertyId: scope.propertyId } : {}),
      ...(search.from ? { from: search.from } : {}),
      ...(search.to ? { to: search.to } : {}),
    },
    { enabled: !reversed },
  );
  return (
    <TabbedPage household={household} title={t("maintenance.reports.title")} testId="reports-page">
      <PropertySelector scope={scope} />
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField
          label={t("maintenance.reports.groupBy")}
          value={groupBy}
          options={COST_REPORT_GROUPS.map((value) => ({ value, label: t(`maintenance.reports.group.${value}`) }))}
          onChange={(event) => set({ groupBy: COST_REPORT_GROUPS.find((value) => value === event.target.value) })}
        />
        <TextField label={t("maintenance.history.from")} type="date" value={search.from ?? ""} onChange={(event) => set({ from: event.target.value })} />
        <TextField label={t("maintenance.history.to")} type="date" value={search.to ?? ""} onChange={(event) => set({ to: event.target.value })} />
      </div>
      {reversed ? (
        <p role="alert" className="text-sm text-danger">
          {t("maintenance.history.reversed")}
        </p>
      ) : (
        <Loaded query={report}>{(data) => <Report report={data} groupBy={groupBy} range={[search.from, search.to].filter(Boolean).join("-")} />}</Loaded>
      )}
    </TabbedPage>
  );
}
