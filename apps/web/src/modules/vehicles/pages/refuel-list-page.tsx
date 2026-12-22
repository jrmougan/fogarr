import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useRefuel, useRefuels } from "@fogarr/module-vehicles/client/use-refuels";
import { useVehicle } from "@fogarr/module-vehicles/client/use-vehicles";
import type { Refuel } from "@fogarr/module-vehicles/domain/types";
import { CostBadge } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { ConsumptionSection } from "../components/consumption-section";
import { VehiclesPage } from "../components/page";
import { Badge, EmptyState, Loaded, mayWrite, PagedList, useCurrency, useEnumLabel, useFormat, useVehiclesConfig } from "../components/shared";
import type { RefuelsSearch } from "./search";

/** Tras guardar: el consumo del tramo que cierra, el coste con «Ajustar reparto» y los avisos (flujo A, paso 5). */
function SavedRefuel({ householdId, vehicleId, search, refuelId }: { householdId: string; vehicleId: string; search: RefuelsSearch; refuelId: string }) {
  const t = useTranslations();
  const { consumption } = useFormat();
  const { settings } = useVehiclesConfig(householdId);
  const refuel = useRefuel(householdId, vehicleId, refuelId);
  // El que ya no existe (se borró y se volvió atrás) no se anuncia.
  if (!refuel.data) return null;
  const { segment, energyKind, cost } = refuel.data;
  const { reason } = search;
  return (
    <Card>
      <output className="text-sm" data-testid="refuel-saved">
        {t("vehicles.refuels.saved")}
        {segment ? <strong className="block text-lg tabular-nums">{consumption(segment.consumptionMilliPer100Km, energyKind, settings.consumptionFormat)}</strong> : <span className="block text-muted">{t("vehicles.consumption.empty")}</span>}
      </output>
      {search.jump ? <p className="text-sm text-danger">{t("vehicles.warning.ODOMETER_JUMP")}</p> : null}
      {cost ? <CostBadge householdId={householdId} cost={cost} /> : null}
      {reason && cost?.status !== "LINKED" ? (
        <p role="alert" className="text-sm text-danger">
          {t("core.costs.notLinked")}. {t(`core.costs.reason.${t.has(`core.costs.reason.${reason}`) ? reason : "unknown"}`)}
        </p>
      ) : null}
    </Card>
  );
}

function RefuelRow({ householdId, refuel }: { householdId: string; refuel: Refuel }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, km, quantity, money, consumption } = useFormat();
  const currency = useCurrency(householdId);
  const { settings } = useVehiclesConfig(householdId);
  return (
    <li className="flex items-start gap-3 rounded-card border border-border bg-surface p-3" data-testid="refuel-row">
      <div className="min-w-0 flex-1">
        <Link to="/h/$householdId/vehicles/$vehicleId/refuels/$refuelId" params={{ householdId, vehicleId: refuel.vehicleId, refuelId: refuel.id }} className="text-sm font-medium hover:underline">
          {date(refuel.refuelDate)} · {quantity(refuel.quantityMilli, refuel.energyKind)}
        </Link>
        <p className="text-sm break-words text-muted">{[label("energy", refuel.energyKind), refuel.odometerKm === null ? null : km(refuel.odometerKm), refuel.station].filter(Boolean).join(" · ")}</p>
        <p className="flex flex-wrap gap-2">
          {refuel.isFullTank ? null : <Badge>{t("vehicles.refuels.partial")}</Badge>}
          {refuel.missedPrevious ? <Badge>{t("vehicles.refuels.missed")}</Badge> : null}
        </p>
      </div>
      <div className="shrink-0 text-right text-sm tabular-nums">
        {refuel.amountCents !== null && currency ? <p className="font-medium">{money(refuel.amountCents, currency)}</p> : null}
        {refuel.segment ? <p className="text-muted">{consumption(refuel.segment.consumptionMilliPer100Km, refuel.energyKind, settings.consumptionFormat)}</p> : null}
      </div>
    </li>
  );
}

/** Repostajes y recargas de un vehículo, con su consumo (RF-VEH-08 y 10). */
export function RefuelListPage({ household, vehicleId, search }: { household: HouseholdView; vehicleId: string; search: RefuelsSearch }) {
  const t = useTranslations();
  const vehicle = useVehicle(household.id, vehicleId);
  const refuels = useRefuels(household.id, vehicleId);
  const items = (refuels.data?.pages ?? []).flatMap((page) => page.items);
  const add =
    vehicle.data?.tracksEnergy && mayWrite(household, vehicle.data, "vehicles.log.create") ? (
      <Button asChild>
        <Link to="/h/$householdId/vehicles/$vehicleId/refuels/new" params={{ householdId: household.id, vehicleId }} data-testid="refuel-add">
          <Icon name="Fuel" />
          {t("vehicles.refuels.new")}
        </Link>
      </Button>
    ) : null;
  return (
    <VehiclesPage household={household} title={t("vehicles.refuels.title")} back={{ vehicleId, name: vehicle.data?.name }} action={add} testId="refuels-page">
      <Loaded query={vehicle} notFound={t("vehicles.common.missing")}>
        {() => (
          <>
            {search.saved ? <SavedRefuel householdId={household.id} vehicleId={vehicleId} search={search} refuelId={search.saved} /> : null}
            {items.length > 0 ? <ConsumptionSection householdId={household.id} vehicleId={vehicleId} /> : null}
            <PagedList query={refuels} isEmpty={items.length === 0} empty={<EmptyState text={t("vehicles.refuels.empty")} testId="refuels-empty" />}>
              <ul className="flex flex-col gap-2">
                {items.map((refuel) => (
                  <RefuelRow key={refuel.id} householdId={household.id} refuel={refuel} />
                ))}
              </ul>
            </PagedList>
          </>
        )}
      </Loaded>
    </VehiclesPage>
  );
}
