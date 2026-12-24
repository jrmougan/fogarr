import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseAnalyticsSearch } from "@/modules/expenses/components/analytics-search";
import { AnalyticsPage } from "@/modules/expenses/pages/analytics-page";

// Fichero fino: la pantalla vive en `src/modules/expenses/pages`. El periodo y la persona van en la URL.
export const Route = createFileRoute("/_app/h/$householdId/expenses/analytics")({
  validateSearch: parseAnalyticsSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.analytics.read"),
  component: AnalyticsPageRoute,
});

function AnalyticsPageRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <AnalyticsPage household={household} search={search} onSearch={(next) => void navigate({ search: next })} />;
}
