import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useRestoreVehicle, useVehicle } from "@fogarr/module-vehicles/client/use-vehicles";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { CostsTab } from "../components/costs-tab";
import { HistoryTab } from "../components/history-tab";
import { MaintenanceTab } from "../components/maintenance-tab";
import { VehicleHeader, VehiclesPage } from "../components/page";
import { PapersTab } from "../components/papers-tab";
import { RemoveVehicleSection } from "../components/remove-vehicle-section";
import { ErrorNote, Loaded, mayDo, mayWrite } from "../components/shared";
import { SummaryTab } from "../components/summary-tab";
import { VEHICLE_TABS, type VehicleTab } from "../components/tabs";

const showTab = (button: HTMLButtonElement | null) => button?.scrollIntoView?.({ block: "nearest", inline: "nearest" });

function Detail({ household, vehicle, tab, onTab, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; tab: VehicleTab; onTab(tab: VehicleTab): void; onRemoved(): void }) {
  const t = useTranslations();
  const restore = useRestoreVehicle();
  const params = { householdId: household.id, vehicleId: vehicle.id };
  const log = mayWrite(household, vehicle, "vehicles.log.create");
  return (
    <>
      <VehicleHeader household={household} vehicle={vehicle} />
      {vehicle.archivedAt ? (
        <Card>
          <p className="text-sm text-muted">{t("vehicles.detail.archivedNote")}</p>
          {mayDo(household, "vehicles.vehicle.archive") ? (
            <Button variant="secondary" className="self-start" disabled={restore.isPending} onClick={() => restore.mutate(params)} data-testid="vehicle-restore">
              {t("vehicles.detail.restore")}
            </Button>
          ) : null}
          <ErrorNote error={restore.error} />
        </Card>
      ) : (
        <div className="flex flex-wrap gap-2" data-testid="vehicle-actions">
          {log && vehicle.tracksEnergy ? (
            <Button asChild>
              <Link to="/h/$householdId/vehicles/$vehicleId/refuels/new" params={params} data-testid="vehicle-refuel">
                <Icon name="Fuel" />
                {t("vehicles.refuels.new")}
              </Link>
            </Button>
          ) : null}
          {log && vehicle.tracksOdometer ? (
            <Button asChild variant="secondary">
              <Link to="/h/$householdId/vehicles/$vehicleId/odometer" params={params} search={{ new: true }} data-testid="vehicle-update-km">
                <Icon name="Gauge" />
                {t("vehicles.odometer.update")}
              </Link>
            </Button>
          ) : null}
          {mayWrite(household, vehicle, "vehicles.vehicle.update") ? (
            <Button asChild variant="secondary">
              <Link to="/h/$householdId/vehicles/$vehicleId/edit" params={params} data-testid="vehicle-edit">
                <Icon name="Pencil" />
                {t("vehicles.common.edit")}
              </Link>
            </Button>
          ) : null}
        </div>
      )}
      <fieldset className="flex min-w-0 gap-1 overflow-x-auto">
        <legend className="sr-only">{t("vehicles.detail.tabs")}</legend>
        {VEHICLE_TABS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={tab === value}
            // En un móvil no caben todas: la elegida por un enlace tiene que quedar a la vista.
            ref={tab === value ? showTab : null}
            onClick={() => onTab(value)}
            className="min-h-11 shrink-0 rounded-card px-3 text-sm text-muted hover:bg-surface focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-primary"
            data-testid={`vehicle-tab-${value}`}
          >
            {t(`vehicles.detail.tab.${value}`)}
          </button>
        ))}
      </fieldset>
      {tab === "summary" ? <SummaryTab household={household} vehicle={vehicle} /> : null}
      {tab === "history" ? <HistoryTab household={household} vehicle={vehicle} /> : null}
      {tab === "maintenance" ? <MaintenanceTab householdId={household.id} vehicle={vehicle} /> : null}
      {tab === "costs" ? <CostsTab householdId={household.id} vehicle={vehicle} /> : null}
      {tab === "papers" ? <PapersTab householdId={household.id} vehicle={vehicle} /> : null}
      {/* Sin archivar, se borra desde «Editar los datos». */}
      {vehicle.archivedAt ? <RemoveVehicleSection household={household} vehicle={vehicle} onRemoved={onRemoved} /> : null}
    </>
  );
}

/** Ficha de un vehículo: Resumen, Historial, Mantenimiento, Costes y Papeles. */
export function VehicleDetailPage({ household, vehicleId, tab, onTab, onRemoved }: { household: HouseholdView; vehicleId: string; tab: VehicleTab; onTab(tab: VehicleTab): void; onRemoved(): void }) {
  const t = useTranslations();
  const vehicle = useVehicle(household.id, vehicleId);
  return (
    <VehiclesPage household={household} back="garage" testId="vehicle-page">
      <Loaded query={vehicle} notFound={t("vehicles.common.missing")}>
        {(data) => <Detail key={data.id} household={household} vehicle={data} tab={tab} onTab={onTab} onRemoved={onRemoved} />}
      </Loaded>
    </VehiclesPage>
  );
}
