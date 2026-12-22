import { createFileRoute } from "@tanstack/react-router";
import { OtherCostsPage } from "@/modules/vehicles/pages/other-cost-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/other-costs/")({
  component: OtherCostListRoute,
});

function OtherCostListRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <OtherCostsPage household={household} vehicleId={vehicleId} />;
}
