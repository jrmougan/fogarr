import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useVehiclesOverview } from "@fogarr/module-vehicles/client/use-vehicles";
import { WidgetError, WidgetLoading } from "@/core/components";
import { toHouseholdView, type WidgetProps } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { DueRow } from "../components/due";
import { actionLinkClass, mayDo } from "../components/shared";

const WIDGET_SIZE = 5;

/** Widget «Vehículos» del panel (RF-VEH-37): lo que vence y acceso rápido a «Repostaje». */
export function VehiclesUpcomingWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const household = useHousehold(householdId);
  const overview = useVehiclesOverview(householdId);
  if (household.isPending || overview.isPending) return <WidgetLoading title={title} />;
  if (household.isError || overview.isError)
    return (
      <WidgetError
        title={title}
        onRetry={() => {
          if (household.isError) void household.refetch();
          if (overview.isError) void overview.refetch();
        }}
      />
    );
  const view = toHouseholdView(household.data);
  const { upcoming, vehicleCount, suggestedVehicleId } = overview.data;
  if (vehicleCount === 0) {
    return (
      <Card title={title}>
        <p className="text-sm text-muted" data-testid="widget-vehicles-empty">
          {t("vehicles.garage.empty.all")}
        </p>
        {mayDo(view, "vehicles.vehicle.create") ? (
          <Button asChild variant="secondary" className="self-start">
            <Link to="/h/$householdId/vehicles/new" params={{ householdId }}>
              <Icon name="Plus" />
              {t("vehicles.garage.add")}
            </Link>
          </Button>
        ) : null}
      </Card>
    );
  }
  return (
    <Card title={title}>
      {upcoming.length === 0 ? (
        <p className="text-sm text-muted">{t("vehicles.due.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="widget-vehicles-upcoming">
          {upcoming.slice(0, WIDGET_SIZE).map((due) => (
            <DueRow key={due.id} householdId={householdId} due={due} showVehicle />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {suggestedVehicleId && mayDo(view, "vehicles.log.create") ? (
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/vehicles/$vehicleId/refuels/new" params={{ householdId, vehicleId: suggestedVehicleId }} data-testid="widget-refuel">
              <Icon name="Fuel" />
              {t("vehicles.refuels.new")}
            </Link>
          </Button>
        ) : null}
        <Link to="/h/$householdId/vehicles" params={{ householdId }} className={actionLinkClass}>
          {t("vehicles.widget.open")}
        </Link>
      </div>
    </Card>
  );
}
