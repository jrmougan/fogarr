import { createFileRoute } from "@tanstack/react-router";
import { InspectionsPage } from "@/modules/vehicles/pages/inspection-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/inspections/")({
  component: InspectionListRoute,
});

function InspectionListRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <InspectionsPage household={household} vehicleId={vehicleId} />;
}
