import { useTranslations } from "use-intl";
import { useVehicleCosts } from "@fogarr/module-vehicles/client/use-costs";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { InternalLink, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField } from "@/ui";
import { ShareBar } from "./bar-chart";
import { costRange, COST_PERIODS, type CostPeriod } from "./cost-period";
import { CsvLinks } from "./csv-links";
import { MoneyOverTime } from "./money-over-time";
import { EmptyState, Loaded, useEnumLabel, useFormat } from "./shared";
import { TcoCard } from "./tco-card";

/**
 * Costes de un vehículo (RF-VEH-40, 41 y 43): total del periodo, cada categoría con sus registros, los
 * meses, el coste total de propiedad y la descarga. Las sumas son las del servidor.
 */
export function CostsPanel({ household, vehicle, period, onPeriod }: { household: HouseholdView; vehicle: VehicleDetail; period: CostPeriod; onPeriod(period: CostPeriod): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const { date, money } = useFormat();
  const costs = useVehicleCosts(household.id, vehicle.id, costRange(period, today, vehicle));
  return (
    <div className="flex flex-col gap-4" data-testid="vehicle-costs">
      <SelectField
        label={t("vehicles.costs.period")}
        value={period}
        options={COST_PERIODS.filter((value) => value !== "owned" || vehicle.purchaseDate !== null).map((value) => ({ value, label: t(`vehicles.costs.periods.${value}`) }))}
        onChange={(event) => onPeriod(COST_PERIODS.find((value) => value === event.target.value) ?? "year")}
      />
      <Loaded query={costs}>
        {(data) =>
          data.categories.length === 0 ? (
            <EmptyState text={t("vehicles.costs.empty")} testId="costs-empty" />
          ) : (
            <>
              <Card>
                <p className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm text-muted">{t("vehicles.costs.total")}</span>
                  <span className="text-2xl font-bold tabular-nums" data-testid="costs-total">
                    {money(data.totalCents, data.currency)}
                  </span>
                </p>
              </Card>
              <section className="flex flex-col gap-2">
                <h2 className="text-base font-semibold">{t("vehicles.costs.byCategory")}</h2>
                {data.categories.map(({ category, totalCents, count }) => (
                  <details key={category} className="rounded-card border border-border bg-surface" data-testid="costs-category" data-category={category}>
                    <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 px-4 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary">
                      <span className="min-w-0 flex-1 font-medium">{label("costCategory", category)}</span>
                      <span className="text-muted">{t("vehicles.costs.records", { count })}</span>
                      <span className="font-semibold tabular-nums">{money(totalCents, data.currency)}</span>
                      <ShareBar ratio={totalCents / data.totalCents} />
                    </summary>
                    <ul className="flex flex-col px-4 pb-3">
                      {data.entries
                        .filter((entry) => entry.category === category)
                        .map((entry) => (
                          <li key={`${entry.entityType}:${entry.entityId}`} className="flex flex-wrap items-center justify-between gap-x-3 border-t border-border text-sm" data-testid="costs-entry">
                            <InternalLink href={`/h/${household.id}${entry.path}`} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center py-1 hover:underline">
                              <span className="break-words">{entry.title}</span>
                              <time dateTime={entry.date} className="text-xs text-muted">
                                {date(entry.date)}
                              </time>
                            </InternalLink>
                            <span className="tabular-nums">{money(entry.amountCents, data.currency)}</span>
                          </li>
                        ))}
                    </ul>
                  </details>
                ))}
                {data.truncated ? <p className="text-sm text-muted">{t("vehicles.costs.truncated")}</p> : null}
              </section>
              <MoneyOverTime
                key={period}
                household={household}
                title={t("vehicles.costs.overTime")}
                months={data.months.map(({ month, totalCents }) => ({ key: month, cents: totalCents }))}
                from={data.from}
                to={data.to}
                currency={data.currency}
                testId="costs-months"
              />
            </>
          )
        }
      </Loaded>
      <TcoCard household={household} vehicle={vehicle} onRecords={() => onPeriod(vehicle.purchaseDate === null ? "all" : "owned")} />
      <CsvLinks household={household} vehicle={vehicle} />
    </div>
  );
}
