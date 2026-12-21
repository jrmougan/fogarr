import { createFileRoute } from "@tanstack/react-router";
import { ServicePlansPage } from "@/modules/vehicles/pages/service-plan-pages";
import { parsePlanSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/service-plans/")({
  validateSearch: parsePlanSearch,
  component: ServicePlansRoute,
});

function ServicePlansRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const { plan } = Route.useSearch();
  return <ServicePlansPage household={household} vehicleId={vehicleId} planId={plan} />;
}
