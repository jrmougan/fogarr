import { createFileRoute } from "@tanstack/react-router";
import { InsurancePage } from "@/modules/vehicles/pages/insurance-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/insurance/")({
  component: PolicyListRoute,
});

function PolicyListRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <InsurancePage household={household} vehicleId={vehicleId} />;
}
