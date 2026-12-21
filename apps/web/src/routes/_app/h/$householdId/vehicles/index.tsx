import { createFileRoute } from "@tanstack/react-router";
import { GaragePage } from "@/modules/vehicles/pages/garage-page";
import { parseGarageSearch } from "@/modules/vehicles/pages/search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/")({
  validateSearch: parseGarageSearch,
  component: GarageRoute,
});

function GarageRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <GaragePage
      household={household}
      search={search}
      onView={(view) => void navigate({ search: { garage: true, ...(view ? { view } : {}) }, replace: true })}
      onOnly={(vehicleId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
