import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseHistorySearch } from "@/modules/maintenance/pages/search";
import { HistoryPage } from "@/modules/maintenance/pages/history-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/history")({
  validateSearch: parseHistorySearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.intervention.read"),
  component: HistoryRoute,
});

function HistoryRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <HistoryPage household={household} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
