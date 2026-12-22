import { createFileRoute } from "@tanstack/react-router";
import { TaxesPage } from "@/modules/vehicles/pages/tax-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/taxes/")({
  component: TaxListRoute,
});

function TaxListRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <TaxesPage household={household} vehicleId={vehicleId} />;
}
