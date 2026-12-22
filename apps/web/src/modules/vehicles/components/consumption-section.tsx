import { useState } from "react";
import { useTranslations } from "use-intl";
import { useConsumption } from "@fogarr/module-vehicles/client/use-refuels";
import type { Consumption } from "@fogarr/module-vehicles/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField } from "@/ui";
import { CONSUMPTION_PERIODS, consumptionRange, type ConsumptionPeriod } from "./consumption-period";
import { LineChart } from "./line-chart";
import { MoneyOverTime } from "./money-over-time";
import { DataRow, EmptyState, Loaded, useEnumLabel, useFormat, useVehiclesConfig } from "./shared";

type EnergyConsumption = Consumption["energies"][number];

function EnergyBlock({ energy, currency, showName, format }: { energy: EnergyConsumption; currency: string; showName: boolean; format: "PER_100_KM" | "KM_PER_UNIT" }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { locale, date, km, money, quantity, consumption, unitPrice } = useFormat();
  const name = label("energy", energy.energyKind);
  const show = (value: number | null) => (value === null ? null : consumption(value, energy.energyKind, format));
  // La gráfica sigue la unidad elegida: en km/L, más arriba es mejor.
  const points = energy.segments.map((segment) => ({ id: segment.refuelId, date: segment.date, value: format === "KM_PER_UNIT" ? 100_000 / Math.max(1, segment.consumptionMilliPer100Km) : segment.consumptionMilliPer100Km / 1_000, milli: segment.consumptionMilliPer100Km }));
  const milliOf = new Map(points.map((point) => [point.id, point.milli]));
  return (
    <section className="flex flex-col gap-3" data-testid={`consumption-${energy.energyKind}`}>
      {showName ? <h3 className="font-semibold">{name}</h3> : null}
      <dl className="flex flex-col gap-2">
        <DataRow label={t("vehicles.consumption.average")}>{show(energy.averageMilliPer100Km)}</DataRow>
        <DataRow label={t("vehicles.consumption.last")}>{show(energy.lastMilliPer100Km)}</DataRow>
        <DataRow label={t("vehicles.consumption.best")}>{energy.segments.length > 1 ? show(energy.bestMilliPer100Km) : null}</DataRow>
        <DataRow label={t("vehicles.consumption.worst")}>{energy.segments.length > 1 ? show(energy.worstMilliPer100Km) : null}</DataRow>
        <DataRow label={t("vehicles.consumption.cost")}>{energy.costCentsPer100Km === null ? null : t("vehicles.consumption.per100", { amount: money(energy.costCentsPer100Km, currency) })}</DataRow>
        <DataRow label={t("vehicles.consumption.averagePrice")}>{energy.averageUnitPriceMillis === null ? null : unitPrice(energy.averageUnitPriceMillis, energy.energyKind, currency)}</DataRow>
        <DataRow label={t("vehicles.consumption.total")}>{`${quantity(energy.totalQuantityMilli, energy.energyKind)} · ${money(energy.totalAmountCents, currency)}`}</DataRow>
      </dl>
      {energy.segments.length === 0 ? <p className="text-sm text-muted">{t("vehicles.consumption.empty")}</p> : null}
      <LineChart
        points={points}
        alt={t("vehicles.consumption.chart", { energy: name })}
        formatAxis={(value) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)}
        formatPoint={(point) => `${date(point.date)}: ${show(milliOf.get(point.id) ?? null) ?? ""}`}
        formatDate={date}
        testId={`consumption-chart-${energy.energyKind}`}
      />
      {energy.segments.length > 0 ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-primary">{t("vehicles.consumption.table")}</summary>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm tabular-nums">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 pr-3 font-medium">{t("vehicles.common.date")}</th>
                  <th className="py-1 pr-3 font-medium">{t("vehicles.consumption.distance")}</th>
                  <th className="py-1 font-medium">{t("vehicles.consumption.title")}</th>
                </tr>
              </thead>
              <tbody>
                {energy.segments.toReversed().map((segment) => (
                  <tr key={segment.refuelId} className="border-t border-border">
                    <td className="py-1 pr-3">{date(segment.date)}</td>
                    <td className="py-1 pr-3">{km(segment.distanceKm)}</td>
                    <td className="py-1">{show(segment.consumptionMilliPer100Km)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </section>
  );
}

/** Consumo por energía y periodo, de lleno a lleno (RF-VEH-10 y 11); con dos, el coste sumado es la cifra comparable. */
export function ConsumptionSection({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const { money } = useFormat();
  const { settings } = useVehiclesConfig(household.id);
  const today = useToday(household.timezone);
  const [period, setPeriod] = useState<ConsumptionPeriod>("year");
  const query = useConsumption(household.id, vehicleId, consumptionRange(period, today));
  return (
    <section className="flex flex-col gap-4">
      <SelectField
        label={t("vehicles.consumption.period")}
        value={period}
        options={CONSUMPTION_PERIODS.map((value) => ({ value, label: t(`vehicles.consumption.periods.${value}`) }))}
        onChange={(event) => setPeriod(CONSUMPTION_PERIODS.find((value) => value === event.target.value) ?? "year")}
      />
      <Loaded query={query}>
        {(data) =>
          data.energies.length === 0 ? (
            <EmptyState text={t("vehicles.consumption.emptyPeriod")} testId="consumption-empty" />
          ) : (
            <>
              <Card title={t("vehicles.consumption.title")}>
                {data.energies.length > 1 ? (
                  <>
                    {data.combinedCostCentsPer100Km === null ? null : (
                      <p className="text-lg font-semibold tabular-nums" data-testid="consumption-combined">
                        {t("vehicles.consumption.per100", { amount: money(data.combinedCostCentsPer100Km, data.currency) })}
                      </p>
                    )}
                    <p className="text-sm text-muted">{t("vehicles.consumption.twoEnergies")}</p>
                  </>
                ) : null}
                {data.energies.map((energy) => (
                  <EnergyBlock key={energy.energyKind} energy={energy} currency={data.currency} showName={data.energies.length > 1} format={settings.consumptionFormat} />
                ))}
              </Card>
              <MoneyOverTime
                key={period}
                household={household}
                title={t("vehicles.consumption.spending")}
                months={data.months.map(({ month, amountCents }) => ({ key: month, cents: amountCents }))}
                from={data.from}
                to={data.to}
                currency={data.currency}
                testId="consumption-months"
              />
            </>
          )
        }
      </Loaded>
    </section>
  );
}
