import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parsePropertySearch } from "@/modules/maintenance/pages/search";
import { MaintenanceHomePage } from "@/modules/maintenance/pages/maintenance-home-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/")({
  validateSearch: parsePropertySearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.read"),
  component: MaintenanceHomeRoute,
});

function MaintenanceHomeRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <MaintenanceHomePage household={household} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
