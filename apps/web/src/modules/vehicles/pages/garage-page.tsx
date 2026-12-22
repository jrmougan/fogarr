import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useVehicles, useVehiclesOverview } from "@fogarr/module-vehicles/client/use-vehicles";
import type { Vehicle } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { DueRow, DueStatusBadge } from "../components/due";
import { OpenIssueList, OpenIssuesBadge } from "../components/open-issues";
import { VehiclePhoto, VehiclesPage, vehicleSubtitle } from "../components/page";
import { actionLinkClass, Badge, EmptyState, Loaded, mayDo, mayWrite, useEnumLabel, useFormat } from "../components/shared";
import { GARAGE_VIEWS, type GarageSearch, type GarageView } from "./search";

/** Vencimientos, y averías, que enseña la banda de arriba. */
const BAND_SIZE = 3;

function VehicleCard({ household, vehicle }: { household: HouseholdView; vehicle: Vehicle }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { km } = useFormat();
  const params = { householdId: household.id, vehicleId: vehicle.id };
  return (
    <li className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3" data-testid="vehicle-card" data-vehicle={vehicle.name}>
      <div className="flex items-start gap-3">
        <VehiclePhoto householdId={household.id} vehicle={vehicle} />
        <div className="min-w-0 flex-1">
          <Link to="/h/$householdId/vehicles/$vehicleId" params={params} className="font-semibold break-words hover:underline">
            {vehicle.name}
          </Link>
          <p className="text-sm break-words text-muted">{vehicleSubtitle(vehicle) || label("type", vehicle.type)}</p>
          {vehicle.currentOdometerKm === null ? null : <p className="text-sm tabular-nums">{km(vehicle.currentOdometerKm)}</p>}
          <p className="mt-1 flex flex-wrap gap-2">
            {vehicle.archivedAt ? <Badge>{t("vehicles.common.archived")}</Badge> : null}
            {vehicle.overdueCount > 0 ? <DueStatusBadge status="OVERDUE" count={vehicle.overdueCount} /> : null}
            {vehicle.dueSoonCount > 0 ? <DueStatusBadge status="DUE_SOON" count={vehicle.dueSoonCount} /> : null}
            <OpenIssuesBadge count={vehicle.openIssueCount} />
          </p>
        </div>
      </div>
      {vehicle.tracksEnergy && mayWrite(household, vehicle, "vehicles.log.create") ? (
        <Link to="/h/$householdId/vehicles/$vehicleId/refuels/new" params={params} className={actionLinkClass} aria-label={t("vehicles.refuels.newOf", { name: vehicle.name })}>
          {t("vehicles.refuels.new")}
        </Link>
      ) : null}
    </li>
  );
}

/** Garaje (RF-VEH-03): los vehículos, con lo que tienen vencido o cerca, y lo próximo y las averías de todos. */
export function GaragePage({ household, search, onView, onOnly }: { household: HouseholdView; search: GarageSearch; onView(view: GarageView | undefined): void; onOnly(vehicleId: string): void }) {
  const t = useTranslations();
  const { view } = search;
  const vehicles = useVehicles(household.id, view === "archived" ? { archived: true } : view === "mine" ? { mine: true } : {});
  const overview = useVehiclesOverview(household.id);
  const direct = !search.garage && !view;
  const only = direct && vehicles.data?.items.length === 1 && vehicles.data.nextCursor === null ? vehicles.data.items[0]?.id : undefined;
  useEffect(() => {
    if (only) onOnly(only);
    // `onOnly` navega: solo cuenta que haya un único vehículo.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [only]);
  const suggested = overview.data?.suggestedVehicleId;
  const upcoming = overview.data?.upcoming.slice(0, BAND_SIZE) ?? [];
  const issues = overview.data?.openIssues.slice(0, BAND_SIZE) ?? [];
  const create = mayDo(household, "vehicles.vehicle.create");
  const addLink = (
    <Button asChild variant="secondary">
      <Link to="/h/$householdId/vehicles/new" params={{ householdId: household.id }} data-testid="vehicle-add">
        <Icon name="Plus" />
        {t("vehicles.garage.add")}
      </Link>
    </Button>
  );
  return (
    <VehiclesPage
      household={household}
      title={t("vehicles.garage.title")}
      testId="module-vehicles"
      action={
        <div className="flex flex-wrap gap-2">
          {suggested && mayDo(household, "vehicles.log.create") ? (
            <Button asChild>
              <Link to="/h/$householdId/vehicles/$vehicleId/refuels/new" params={{ householdId: household.id, vehicleId: suggested }} data-testid="garage-refuel">
                <Icon name="Fuel" />
                {t("vehicles.refuels.new")}
              </Link>
            </Button>
          ) : null}
          {create ? addLink : null}
        </div>
      }
    >
      {upcoming.length > 0 && view !== "archived" ? (
        <Card title={t("vehicles.due.title")}>
          <ul className="flex flex-col gap-3" data-testid="garage-upcoming">
            {upcoming.map((due) => (
              <DueRow key={due.id} householdId={household.id} due={due} showVehicle />
            ))}
          </ul>
        </Card>
      ) : null}
      {issues.length > 0 && view !== "archived" ? (
        <Card title={t("vehicles.garage.issues")}>
          <OpenIssueList householdId={household.id} issues={issues} testId="garage-issues" />
        </Card>
      ) : null}
      <fieldset className="flex flex-wrap gap-1">
        <legend className="sr-only">{t("vehicles.garage.filter")}</legend>
        {[undefined, ...GARAGE_VIEWS].map((value) => (
          <button
            key={value ?? "all"}
            type="button"
            aria-pressed={view === value}
            onClick={() => onView(value)}
            className="min-h-11 rounded-card px-3 text-sm text-muted hover:bg-surface focus-visible:outline-2 focus-visible:outline-primary aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-primary"
          >
            {t(`vehicles.garage.view.${value ?? "all"}`)}
          </button>
        ))}
      </fieldset>
      <Loaded query={vehicles}>
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState text={t(`vehicles.garage.empty.${view ?? "all"}`)} testId="garage-empty" />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {items.map((vehicle) => (
                <VehicleCard key={vehicle.id} household={household} vehicle={vehicle} />
              ))}
            </ul>
          )
        }
      </Loaded>
    </VehiclesPage>
  );
}
