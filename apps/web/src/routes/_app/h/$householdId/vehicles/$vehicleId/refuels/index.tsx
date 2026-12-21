import { createFileRoute } from "@tanstack/react-router";
import { RefuelListPage } from "@/modules/vehicles/pages/refuel-list-page";
import { parseRefuelsSearch } from "@/modules/vehicles/pages/search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/refuels/")({
  validateSearch: parseRefuelsSearch,
  component: RefuelsRoute,
});

function RefuelsRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <RefuelListPage key={vehicleId} household={household} vehicleId={vehicleId} search={Route.useSearch()} />;
}
