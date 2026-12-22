import { createFileRoute } from "@tanstack/react-router";
import { FinesPage } from "@/modules/vehicles/pages/fine-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/fines/")({
  component: FineListRoute,
});

function FineListRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <FinesPage household={household} vehicleId={vehicleId} />;
}
