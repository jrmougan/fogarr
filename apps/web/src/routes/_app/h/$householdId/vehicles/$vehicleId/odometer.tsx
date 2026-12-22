import { createFileRoute } from "@tanstack/react-router";
import { parseOdometerSearch } from "@/modules/vehicles/pages/search";
import { OdometerPage } from "@/modules/vehicles/pages/odometer-page";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/odometer")({
  validateSearch: parseOdometerSearch,
  component: OdometerRoute,
});

function OdometerRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const { new: adding = false } = Route.useSearch();
  return <OdometerPage key={vehicleId} household={household} vehicleId={vehicleId} adding={adding} />;
}
