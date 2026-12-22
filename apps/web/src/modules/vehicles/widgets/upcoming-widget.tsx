import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useVehiclesOverview } from "@fogarr/module-vehicles/client/use-vehicles";
import { WidgetError, WidgetLoading } from "@/core/components";
import { toHouseholdView, type WidgetProps } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { DueRow } from "../components/due";
import { OpenIssueList } from "../components/open-issues";
import { actionLinkClass, mayDo } from "../components/shared";

const WIDGET_SIZE = 5;
const WIDGET_ISSUES = 3;

/** Widget «Vehículos» del panel (RF-VEH-37): lo que vence, las averías abiertas y acceso rápido a «Repostaje». */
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
  const { upcoming, openIssues, vehicleCount, suggestedVehicleId } = overview.data;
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
      {openIssues.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t("vehicles.garage.openIssues", { count: openIssues.length })}</h3>
          <OpenIssueList householdId={householdId} issues={openIssues.slice(0, WIDGET_ISSUES)} testId="widget-vehicles-issues" />
        </section>
      ) : null}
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
