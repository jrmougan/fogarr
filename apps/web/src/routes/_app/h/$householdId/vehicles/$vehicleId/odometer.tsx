import { createFileRoute } from "@tanstack/react-router";
import { OdometerPage } from "@/modules/vehicles/pages/odometer-page";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/odometer")({
  component: OdometerRoute,
});

function OdometerRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <OdometerPage key={vehicleId} household={household} vehicleId={vehicleId} />;
}
