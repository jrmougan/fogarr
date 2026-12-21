import { useTranslations } from "use-intl";
import type { Contract } from "@fogarr/module-maintenance/domain/types";
import { Card } from "@/ui";
import { useConsumptionText, useUnitLabel } from "./contract-row";
import { useFormat } from "./shared";
import { YearBars } from "./year-chart";

type Year = NonNullable<Contract["byYear"]>[number];

/**
 * Consumo por año, del más antiguo al más reciente. Solo en la unidad más reciente: kWh y m³ no se
 * comparan en un mismo eje (la tabla los enseña todos).
 */
export function consumptionYears(years: readonly Year[]): { unit: string | null; bars: Array<{ year: number; value: number }> } {
  const measured = years.filter((entry) => entry.consumptionMilli !== null);
  const unit = measured[0]?.consumptionUnit ?? null;
  return { unit, bars: measured.filter((entry) => entry.consumptionUnit === unit).map((entry) => ({ year: entry.year, value: entry.consumptionMilli ?? 0 })).reverse() };
}

/** Coste y consumo por año (RF-MAN-47 b): dos gráficas y la tabla con los mismos datos. */
export function ContractYears({ contract }: { contract: Contract }) {
  const t = useTranslations();
  const { locale, money } = useFormat();
  const consumptionText = useConsumptionText();
  const unitLabel = useUnitLabel();
  const years = contract.byYear ?? [];
  if (years.length === 0) return null;
  const compact = new Intl.NumberFormat(locale, { style: "currency", currency: contract.currency, notation: "compact", maximumFractionDigits: 1 });
  const compactNumber = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const consumption = consumptionYears(years);
  const amount = (cents: number) => money(cents, contract.currency);
  return (
    <Card>
      <h2 className="font-semibold">{t("maintenance.contracts.byYear")}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <figure className="flex flex-col gap-1">
          <figcaption className="text-sm">{t("maintenance.contracts.costByYear")}</figcaption>
          <YearBars bars={years.map((entry) => ({ year: entry.year, value: entry.totalCents })).reverse()} alt={t("maintenance.contracts.costByYearAlt")} tone="cost" formatAxis={(cents) => compact.format(cents / 100)} formatValue={amount} testId="chart-cost" />
        </figure>
        {consumption.bars.length > 0 ? (
          <figure className="flex flex-col gap-1">
            <figcaption className="text-sm">{t("maintenance.contracts.consumptionByYear", { unit: unitLabel(consumption.unit) })}</figcaption>
            <YearBars bars={consumption.bars} alt={t("maintenance.contracts.consumptionByYearAlt")} tone="consumption" formatAxis={(milli) => compactNumber.format(milli / 1_000)} formatValue={(milli) => consumptionText(milli, consumption.unit)} testId="chart-consumption" />
          </figure>
        ) : null}
      </div>
      <table className="w-full text-sm" data-testid="contract-years">
        <thead>
          <tr className="text-left text-muted">
            <th scope="col" className="py-1 font-normal">
              {t("maintenance.reports.year")}
            </th>
            <th scope="col" className="py-1 text-right font-normal">
              {t("maintenance.work.cost")}
            </th>
            <th scope="col" className="py-1 text-right font-normal">
              {t("maintenance.bills.consumption")}
            </th>
          </tr>
        </thead>
        <tbody>
          {years.map((entry) => (
            <tr key={entry.year} className="border-t border-border">
              <th scope="row" className="py-1 text-left font-normal">
                {entry.year}
              </th>
              <td className="py-1 text-right tabular-nums">{amount(entry.totalCents)}</td>
              <td className="py-1 text-right tabular-nums">{entry.consumptionMilli === null ? "—" : consumptionText(entry.consumptionMilli, entry.consumptionUnit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
