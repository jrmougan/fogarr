import { createFileRoute } from "@tanstack/react-router";
import { DashboardPage } from "@/core/components";

export const Route = createFileRoute("/_app/h/$householdId/")({
  component: HouseholdDashboard,
});

function HouseholdDashboard() {
  const { household, registry } = Route.useRouteContext();
  return <DashboardPage household={household} registry={registry} />;
}
