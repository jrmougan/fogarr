import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useUpdateVehicle } from "@fogarr/module-vehicles/client/use-vehicles";
import { QUICK_FACT_KEYS } from "@fogarr/module-vehicles/client/use-vehicle-form";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { ActivityTimeline, AllocatedCosts } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { DueRow } from "./due";
import { DateField } from "./fields";
import { IssueSection } from "./issue-section";
import { thousandthsText } from "./numbers";
import { actionLinkClass, ContactLine, DataRow, ErrorNote, linkClass, mayWrite, useCurrency, useEnumLabel, useFormat, useMemberName, useVehiclesConfig } from "./shared";

/** Falta la próxima inspección: se propone la del país, y se confirma o se corrige (RF-VEH-20 a). */
function InspectionDateCard({ household, vehicle, inspectionName }: { household: HouseholdView; vehicle: VehicleDetail; inspectionName: string }) {
  const t = useTranslations();
  const { date } = useFormat();
  const update = useUpdateVehicle();
  const suggested = vehicle.suggestedInspectionDate;
  const [day, setDay] = useState(suggested ?? "");
  return (
    <Card title={t("vehicles.detail.inspectionMissing", { inspection: inspectionName })}>
      <p className="text-sm text-muted" data-testid="inspection-suggestion">
        {suggested ? t("vehicles.detail.inspectionSuggested", { date: date(suggested) }) : t("vehicles.detail.inspectionAsk")}
      </p>
      {mayWrite(household, vehicle, "vehicles.vehicle.update") ? (
        <form
          className="flex flex-col gap-2"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (isPlainDate(day) && !update.isPending) update.mutate({ householdId: household.id, vehicleId: vehicle.id, nextInspectionDate: day });
          }}
        >
          <DateField label={t("vehicles.form.nextInspectionDate", { inspection: inspectionName })} value={day} onChange={setDay} />
          <Button type="submit" className="self-start" disabled={!isPlainDate(day) || update.isPending} data-testid="inspection-confirm">
            {t(suggested && day === suggested ? "vehicles.detail.inspectionConfirm" : "common.save")}
          </Button>
          <ErrorNote error={update.error} />
        </form>
      ) : null}
    </Card>
  );
}

/** Pestaña «Resumen»: lo que vence, las averías abiertas, el seguro vigente, el consumo, el uso, los conductores y los datos. */
export function SummaryTab({ household, vehicle }: { household: HouseholdView; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { locale, date, km, money, consumption, decimal } = useFormat();
  const currency = useCurrency(household.id);
  const memberName = useMemberName(household.id);
  const { settings, profile, inspectionName } = useVehiclesConfig(household.id);
  const params = { householdId: household.id, vehicleId: vehicle.id };
  const asksInspection = vehicle.archivedAt === null && vehicle.hasInspection && !vehicle.isInspectionExempt && vehicle.nextInspectionDate === null && vehicle.pendingRecheck === null;
  const environmental = vehicle.environmentalLabel;
  const facts = vehicle.quickFacts;
  const liters = (ml: number) => t("vehicles.detail.liters", { value: thousandthsText(ml, decimal) });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {vehicle.archivedAt ? (
        <Card title={t("vehicles.common.archived")}>
          <dl className="flex flex-col gap-2">
            <DataRow label={t("vehicles.form.archiveReason")}>{vehicle.archiveReason ? label("archiveReason", vehicle.archiveReason) : null}</DataRow>
            <DataRow label={t("vehicles.common.date")}>{vehicle.disposalDate ? date(vehicle.disposalDate) : null}</DataRow>
            <DataRow label={t("vehicles.form.salePrice")}>{vehicle.salePriceCents !== null && currency ? money(vehicle.salePriceCents, currency) : null}</DataRow>
          </dl>
        </Card>
      ) : (
        <Card title={t("vehicles.due.title")}>
          {vehicle.upcoming.length === 0 ? (
            <p className="text-sm text-muted">{t("vehicles.due.emptyVehicle")}</p>
          ) : (
            <ul className="flex flex-col gap-3" data-testid="vehicle-upcoming">
              {vehicle.upcoming.map((due) => (
                <DueRow key={due.id} householdId={household.id} due={due} />
              ))}
            </ul>
          )}
        </Card>
      )}
      <IssueSection household={household} vehicle={vehicle} />
      {asksInspection ? <InspectionDateCard key={vehicle.suggestedInspectionDate} household={household} vehicle={vehicle} inspectionName={inspectionName} /> : null}
      {vehicle.currentPolicies.map((policy) => (
        <Card key={policy.id} title={t("vehicles.detail.policy")}>
          <dl className="flex flex-col gap-2" data-testid="vehicle-policy">
            <DataRow label={t("vehicles.detail.insurer")}>{policy.insurerContact ? <ContactLine household={household} contact={policy.insurerContact} /> : null}</DataRow>
            <DataRow label={t("vehicles.detail.assistance")}>
              {policy.assistanceContact ? <ContactLine household={household} contact={policy.assistanceContact} emergency /> : policy.insurerContact?.emergencyPhone ? <ContactLine household={household} contact={policy.insurerContact} emergency /> : null}
            </DataRow>
            <DataRow label={t("vehicles.detail.policyNumber")}>{policy.policyNumber}</DataRow>
            <DataRow label={t("vehicles.detail.policyUntil")}>{date(policy.endDate)}</DataRow>
          </dl>
          <Link to="/h/$householdId/vehicles/$vehicleId/insurance/$policyId" params={{ ...params, policyId: policy.id }} className={actionLinkClass}>
            {t("vehicles.detail.policyOpen")}
          </Link>
        </Card>
      ))}
      {vehicle.tracksEnergy || vehicle.tracksOdometer ? (
        <Card title={t("vehicles.detail.use")}>
          <dl className="flex flex-col gap-2">
            {vehicle.averageConsumption.map(({ energyKind, averageMilliPer100Km }) => (
              <DataRow key={energyKind} label={t("vehicles.detail.average", { energy: label("energy", energyKind) })}>
                {consumption(averageMilliPer100Km, energyKind, settings.consumptionFormat)}
              </DataRow>
            ))}
            {vehicle.usage ? <DataRow label={t("vehicles.odometer.usage")}>{t(vehicle.usage.source === "DECLARED" ? "vehicles.odometer.usageDeclared" : "vehicles.odometer.usageMeasured", { km: km(vehicle.usage.annualKm) })}</DataRow> : null}
          </dl>
          {vehicle.averageConsumption.length === 0 && vehicle.tracksEnergy ? <p className="text-sm text-muted">{t("vehicles.consumption.empty")}</p> : null}
          <div className="flex flex-wrap gap-x-4">
            {vehicle.tracksEnergy ? (
              <Link to="/h/$householdId/vehicles/$vehicleId/refuels" params={params} className={actionLinkClass} data-testid="vehicle-refuels">
                {t("vehicles.refuels.title")}
              </Link>
            ) : null}
            {vehicle.tracksOdometer ? (
              <Link to="/h/$householdId/vehicles/$vehicleId/odometer" params={params} className={actionLinkClass} data-testid="vehicle-odometer">
                {t("vehicles.odometer.title")}
              </Link>
            ) : null}
          </div>
        </Card>
      ) : null}
      {facts ? (
        <Card title={t("vehicles.detail.facts")}>
          <dl className="flex flex-col gap-2" data-testid="vehicle-facts">
            {QUICK_FACT_KEYS.map((key) => (
              <DataRow key={key} label={t(`vehicles.form.fact.${key}`)}>
                {facts[key]}
              </DataRow>
            ))}
            <DataRow label={t("vehicles.detail.oilCapacity")}>{facts.oilCapacityMl ? liters(facts.oilCapacityMl) : null}</DataRow>
          </dl>
        </Card>
      ) : null}
      <Card title={t("vehicles.detail.data")}>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("vehicles.form.type")}>{label("type", vehicle.type)}</DataRow>
          <DataRow label={t("vehicles.form.drivers")}>
            {vehicle.drivers.map((driver) => (vehicle.drivers.length > 1 && driver.isPrimary ? t("vehicles.detail.primary", { name: memberName(driver.memberId) }) : memberName(driver.memberId))).join(", ")}
          </DataRow>
          <DataRow label={t("vehicles.form.trim")}>{vehicle.trim}</DataRow>
          <DataRow label={t("vehicles.form.modelYear")}>{vehicle.modelYear}</DataRow>
          <DataRow label={t("vehicles.form.color")}>{vehicle.color}</DataRow>
          <DataRow label={t("vehicles.form.fuelType")}>{vehicle.fuelType === "NONE" ? null : label("fuel", vehicle.fuelType)}</DataRow>
          <DataRow label={t("vehicles.form.firstRegistrationDate")}>{vehicle.firstRegistrationDate ? date(vehicle.firstRegistrationDate) : null}</DataRow>
          <DataRow label={t("vehicles.form.environmentalLabel")}>
            {environmental && profile.environmentalLabels.length > 0 ? (t.has(`vehicles.profile.${profile.key}.label.${environmental}`) ? t(`vehicles.profile.${profile.key}.label.${environmental}`) : environmental) : null}
          </DataRow>
          <DataRow label={t("vehicles.form.vin")}>{vehicle.vin}</DataRow>
          <DataRow label={t("vehicles.form.displacementCc")}>{vehicle.displacementCc}</DataRow>
          <DataRow label={t("vehicles.form.powerKw")}>{vehicle.powerKw}</DataRow>
          <DataRow label={t("vehicles.form.fiscalHorsepower")}>{vehicle.fiscalHorsepower === null ? null : new Intl.NumberFormat(locale).format(vehicle.fiscalHorsepower)}</DataRow>
          <DataRow label={t("vehicles.form.tankCapacity")}>{vehicle.tankCapacityMl === null ? null : thousandthsText(vehicle.tankCapacityMl, decimal)}</DataRow>
          <DataRow label={t("vehicles.form.batteryCapacity")}>{vehicle.batteryCapacityWh === null ? null : thousandthsText(vehicle.batteryCapacityWh, decimal)}</DataRow>
          <DataRow label={t("vehicles.form.ownershipKind")}>{vehicle.ownershipKind === "OWNED" ? null : label("ownership", vehicle.ownershipKind)}</DataRow>
          <DataRow label={t("vehicles.form.purchaseDate")}>{vehicle.purchaseDate ? date(vehicle.purchaseDate) : null}</DataRow>
          <DataRow label={t("vehicles.form.purchasePrice")}>{vehicle.purchasePriceCents !== null && currency ? money(vehicle.purchasePriceCents, currency) : null}</DataRow>
          <DataRow label={t("vehicles.form.estimatedValue")}>
            {vehicle.estimatedValueCents !== null && currency ? (vehicle.estimatedValueDate ? t("vehicles.detail.valueOn", { value: money(vehicle.estimatedValueCents, currency), date: date(vehicle.estimatedValueDate) }) : money(vehicle.estimatedValueCents, currency)) : null}
          </DataRow>
          <DataRow label={t("vehicles.common.notes")}>{vehicle.notes}</DataRow>
        </dl>
        {mayWrite(household, vehicle, "vehicles.vehicle.update") ? (
          <Link to="/h/$householdId/vehicles/$vehicleId/edit" params={params} className={`${linkClass} inline-flex min-h-11 items-center self-start text-sm`}>
            {t("vehicles.detail.complete")}
          </Link>
        ) : null}
      </Card>
      <AllocatedCosts household={household} subject={{ moduleId: "vehicles", entityType: "vehicle", entityId: vehicle.id }} />
      <ActivityTimeline household={household} entity={{ moduleId: "vehicles", entityType: "vehicle", entityId: vehicle.id }} />
    </div>
  );
}
