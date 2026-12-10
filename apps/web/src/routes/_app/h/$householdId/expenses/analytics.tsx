import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { AnalyticsPage } from "@/modules/expenses/pages/analytics-page";

// Fichero fino: la pantalla vive en `src/modules/expenses/pages`.
export const Route = createFileRoute("/_app/h/$householdId/expenses/analytics")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.analytics.read"),
  component: AnalyticsPageRoute,
});

function AnalyticsPageRoute() {
  const { household } = Route.useRouteContext();
  return <AnalyticsPage household={household} />;
}
