import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useVehicleTco } from "@fogarr/module-vehicles/client/use-tco";
import type { VehicleDetail, VehicleTco } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField } from "@/ui";
import { actionLinkClass, DataRow, Loaded, mayWrite, useEnumLabel, useFormat } from "./shared";

/** Qué falta para la cifra completa (RF-VEH-40 a). */
function missingData(tco: VehicleTco, vehicle: VehicleDetail): string[] {
  return [
    ...(tco.purchasePriceCents === null ? ["price"] : tco.depreciationCents === null ? ["value"] : []),
    ...(vehicle.purchaseDate === null ? ["date"] : []),
    ...(vehicle.tracksOdometer && tco.costMillisPerKm === null ? ["distance"] : []),
  ];
}

/**
 * Coste total de propiedad (RF-VEH-40): los costes desde la compra más lo que ha perdido de valor, por
 * kilómetro y por mes. Sin saber la depreciación son «costes de uso».
 */
export function TcoCard({ household, vehicle, onRecords }: { household: HouseholdView; vehicle: VehicleDetail; onRecords(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, km, locale, money } = useFormat();
  const [includeFines, setIncludeFines] = useState(true);
  const query = useVehicleTco(household.id, vehicle.id, includeFines ? {} : { includeFines: false });
  const complete = query.data ? query.data.depreciationCents !== null : vehicle.purchasePriceCents !== null;
  const hasFines = query.data?.categories.some(({ category }) => category === "FINE") ?? false;
  return (
    <Card title={t(complete ? "vehicles.tco.title" : "vehicles.tco.usageTitle")}>
      <div className="flex flex-col gap-3" data-testid="vehicle-tco">
        <Loaded query={query}>
          {(tco) => {
            const { currency, depreciationCents } = tco;
            const missing = missingData(tco, vehicle);
            const perKm = (millis: number) => new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 3 }).format(millis / 1_000);
            return (
              <>
                <p>
                  <strong className="block text-2xl tabular-nums" data-testid="tco-total">
                    {money(tco.totalCents, currency)}
                  </strong>
                  <span className="text-sm text-muted">{tco.from === null ? t("vehicles.tco.untilDay", { to: date(tco.to) }) : t("vehicles.tco.between", { from: date(tco.from), to: date(tco.to) })}</span>
                </p>
                <dl className="flex flex-col gap-2">
                  <DataRow label={t("vehicles.tco.perKm")}>{tco.costMillisPerKm === null ? null : t("vehicles.tco.perKmValue", { amount: perKm(tco.costMillisPerKm) })}</DataRow>
                  <DataRow label={t("vehicles.tco.perMonth")}>{tco.costCentsPerMonth === null ? null : money(tco.costCentsPerMonth, currency)}</DataRow>
                  <DataRow label={t("vehicles.tco.distance")}>{tco.distanceKm === null ? null : km(tco.distanceKm)}</DataRow>
                  <DataRow label={t("vehicles.form.purchasePrice")}>{tco.purchasePriceCents === null ? null : money(tco.purchasePriceCents, currency)}</DataRow>
                  <DataRow label={t(tco.depreciationBasis === "SALE" ? "vehicles.form.salePrice" : "vehicles.form.estimatedValue")}>{tco.currentValueCents === null ? null : money(tco.currentValueCents, currency)}</DataRow>
                </dl>
                <table className="w-full text-sm" data-testid="tco-table">
                  <caption className="pb-1 text-left font-medium">{t("vehicles.tco.made")}</caption>
                  <tbody>
                    {depreciationCents === null ? null : (
                      <tr className="border-t border-border">
                        <th scope="row" className="py-1 text-left font-normal">
                          {t(depreciationCents < 0 ? "vehicles.tco.appreciation" : "vehicles.tco.depreciation")}
                        </th>
                        <td className="py-1 text-right tabular-nums">{money(depreciationCents, currency)}</td>
                      </tr>
                    )}
                    {tco.categories.map(({ category, totalCents }) => (
                      <tr key={category} className="border-t border-border">
                        <th scope="row" className="py-1 text-left font-normal">
                          {label("costCategory", category)}
                        </th>
                        <td className="py-1 text-right tabular-nums">{money(totalCents, currency)}</td>
                      </tr>
                    ))}
                    {depreciationCents === null ? null : (
                      <tr className="border-t border-border text-muted">
                        <th scope="row" className="py-1 text-left font-normal">
                          {t("vehicles.tco.usage")}
                        </th>
                        <td className="py-1 text-right tabular-nums" data-testid="tco-usage">
                          {money(tco.usageCents, currency)}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                {missing.length > 0 ? (
                  <div className="text-sm" data-testid="tco-missing">
                    <p>{t("vehicles.tco.missingTitle")}</p>
                    <ul className="list-disc pl-5 text-muted">
                      {missing.map((key) => (
                        <li key={key}>{t(`vehicles.tco.missing.${key}`)}</li>
                      ))}
                    </ul>
                    {mayWrite(household, vehicle, "vehicles.vehicle.update") ? (
                      <Link to="/h/$householdId/vehicles/$vehicleId/edit" params={{ householdId: household.id, vehicleId: vehicle.id }} className={actionLinkClass}>
                        {t("vehicles.detail.complete")}
                      </Link>
                    ) : null}
                  </div>
                ) : null}
              </>
            );
          }}
        </Loaded>
        {hasFines || !includeFines ? <CheckboxField label={t("vehicles.tco.includeFines")} checked={includeFines} onChange={(event) => setIncludeFines(event.target.checked)} /> : null}
        <Button variant="secondary" className="self-start" onClick={onRecords} data-testid="tco-records">
          {t("vehicles.tco.records")}
        </Button>
      </div>
    </Card>
  );
}
