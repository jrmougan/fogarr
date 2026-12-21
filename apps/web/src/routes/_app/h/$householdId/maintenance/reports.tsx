import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseReportSearch } from "@/modules/maintenance/pages/search";
import { CostReportPage } from "@/modules/maintenance/pages/cost-report-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/reports")({
  validateSearch: parseReportSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.intervention.readCosts"),
  component: CostReportRoute,
});

function CostReportRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <CostReportPage household={household} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
