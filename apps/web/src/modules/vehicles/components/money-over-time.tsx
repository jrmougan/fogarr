import { useState } from "react";
import { useTranslations } from "use-intl";
import { formatPlainDate } from "@fogarr/core/lib/dates";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField } from "@/ui";
import { BarChart } from "./bar-chart";
import { byYear, fillMonths, MAX_MONTH_BARS, type MonthTotal } from "./month-chart";
import { useFormat } from "./shared";

/** Importes por mes o por año: gráfica y tabla con las mismas cifras (RF-VEH-11 y RF-VEH-41). */
export function MoneyOverTime({ household, title, months, from, to, currency, testId }: { household: HouseholdView; title: string; months: readonly MonthTotal[]; from: string | null; to: string | null; currency: string; testId: string }) {
  const t = useTranslations();
  const { locale, money } = useFormat();
  const today = useToday(household.timezone);
  const [choice, setChoice] = useState<"month" | "year" | null>(null);
  const filled = fillMonths(months, from, to, today);
  const years = byYear(filled);
  const grouping = years.length < 2 ? "month" : (choice ?? (filled.length > MAX_MONTH_BARS ? "year" : "month"));
  const monthName = (key: string) => formatPlainDate(`${key}-01`, locale, { month: "long", year: "numeric" });
  const bars =
    grouping === "year"
      ? years.map(({ key, cents }) => ({ key, cents, label: key, name: key }))
      : filled.map(({ key, cents }) => ({ key, cents, label: formatPlainDate(`${key}-01`, locale, filled.length > 12 ? { month: "numeric", year: "2-digit" } : { month: "short" }), name: monthName(key) }));
  if (bars.length === 0) return null;
  const axis = new Intl.NumberFormat(locale, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 });
  return (
    <Card title={title}>
      {years.length > 1 ? (
        <SelectField
          label={t("vehicles.costs.groupBy")}
          value={grouping}
          options={(["month", "year"] as const).map((value) => ({ value, label: t(`vehicles.costs.${value}`) }))}
          onChange={(event) => setChoice(event.target.value === "year" ? "year" : "month")}
        />
      ) : null}
      <BarChart bars={bars} alt={t(grouping === "year" ? "vehicles.costs.chartYear" : "vehicles.costs.chartMonth", { title })} formatAxis={(cents) => axis.format(cents / 100)} formatValue={(cents) => money(cents, currency)} testId={`${testId}-chart`} />
      <table className="w-full text-sm" data-testid={testId}>
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr className="text-left text-muted">
            <th scope="col" className="py-1 font-medium">
              {t(`vehicles.costs.${grouping}`)}
            </th>
            <th scope="col" className="py-1 text-right font-medium">
              {t("vehicles.costs.amount")}
            </th>
          </tr>
        </thead>
        <tbody>
          {bars
            .filter((bar) => bar.cents !== 0)
            .toReversed()
            .map((bar) => (
              <tr key={bar.key} className="border-t border-border">
                <th scope="row" className="py-1 text-left font-normal">
                  {bar.name}
                </th>
                <td className="py-1 text-right tabular-nums">{money(bar.cents, currency)}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </Card>
  );
}
