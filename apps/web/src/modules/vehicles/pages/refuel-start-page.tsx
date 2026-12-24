import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { refuelVehicles } from "@fogarr/module-vehicles/client/use-refuel-form";
import { useVehicles } from "@fogarr/module-vehicles/client/use-vehicles";
import type { Vehicle } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { ReadOnlyNote, typeIcon, vehicleSubtitle, VehiclesPage } from "../components/page";
import { EmptyState, Loaded, mayDo, useEnumLabel } from "../components/shared";

/**
 * Nuevo repostaje sin saber de qué vehículo (RF-NUC-66): con uno solo que los lleve se va a su
 * alta (`onOnly`); con varios se elige, primero los que conduce el miembro (RF-VEH-33). El garaje
 * no trae los archivados, que son también los vendidos.
 */
export function RefuelStartPage({ household, onOnly }: { household: HouseholdView; onOnly(vehicleId: string): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const vehicles = useVehicles(household.id);
  const writable = mayDo(household, "vehicles.log.create");
  const offered = refuelVehicles(vehicles.data?.items ?? []);
  const single = offered.length === 1;
  // Con la lista de la caché releyéndose puede haber otro recién dado de alta: no se salta hasta saberlo.
  const only = writable && single && !vehicles.isFetching ? offered[0]?.id : undefined;
  useEffect(() => {
    if (only) onOnly(only);
    // `onOnly` navega: solo cuenta que haya un único vehículo.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [only]);

  const choose = (vehicle: Vehicle) => (
    <li key={vehicle.id}>
      <Link
        to="/h/$householdId/vehicles/$vehicleId/refuels/new"
        params={{ householdId: household.id, vehicleId: vehicle.id }}
        className="flex min-h-14 items-center gap-3 rounded-card border border-border bg-surface p-3 hover:bg-background"
        data-vehicle={vehicle.name}
      >
        <Icon name={typeIcon(vehicle.type)} className="shrink-0 text-primary" />
        <span className="flex min-w-0 flex-col">
          <span className="font-medium break-words">{vehicle.name}</span>
          <span className="text-sm break-words text-muted">{vehicleSubtitle(vehicle) || label("type", vehicle.type)}</span>
        </span>
      </Link>
    </li>
  );

  return (
    <VehiclesPage household={household} title={t("vehicles.quickAction.newRefuel")} back="garage" testId="refuel-start-page">
      {writable ? (
        <Loaded query={vehicles}>
          {({ items }) => {
            if (offered.length === 0) {
              return (
                <EmptyState text={t(items.length === 0 ? "vehicles.garage.empty.all" : "vehicles.refuels.noVehicle")} testId="refuel-no-vehicle">
                  {mayDo(household, "vehicles.vehicle.create") ? (
                    <Button asChild variant="secondary" className="self-start">
                      <Link to="/h/$householdId/vehicles/new" params={{ householdId: household.id }} data-testid="refuel-add-vehicle">
                        <Icon name="Plus" />
                        {t("vehicles.garage.add")}
                      </Link>
                    </Button>
                  ) : null}
                </EmptyState>
              );
            }
            // Con uno solo se está saliendo ya hacia su alta.
            if (single) return <p className="text-sm text-muted">{t("common.loading")}</p>;
            return (
              <>
                <p className="text-sm text-muted">{t("vehicles.refuels.choose")}</p>
                <ul className="flex flex-col gap-2" data-testid="refuel-vehicles">
                  {offered.map(choose)}
                </ul>
              </>
            );
          }}
        </Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </VehiclesPage>
  );
}
