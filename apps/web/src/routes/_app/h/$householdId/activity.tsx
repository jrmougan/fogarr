import { createFileRoute } from "@tanstack/react-router";
import { ActivityPage, parseActivitySearch } from "@/core/components";
import { requirePermission } from "@/core/household";

// Actividad del hogar (RF-NUC-111). Los filtros van en la URL.
export const Route = createFileRoute("/_app/h/$householdId/activity")({
  validateSearch: (search) => parseActivitySearch(search),
  beforeLoad: ({ context }) => requirePermission(context.household, "core.activity.read"),
  component: ActivityRoute,
});

function ActivityRoute() {
  const { household, registry } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <ActivityPage household={household} registry={registry} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
