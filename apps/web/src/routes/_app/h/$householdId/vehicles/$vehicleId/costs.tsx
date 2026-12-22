import { createFileRoute } from "@tanstack/react-router";
import { VehicleCostsPage } from "@/modules/vehicles/pages/costs-page";
import { parseCostsSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/costs")({
  validateSearch: parseCostsSearch,
  component: VehicleCostsRoute,
});

function VehicleCostsRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const { period = "year" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <VehicleCostsPage household={household} vehicleId={vehicleId} period={period} onPeriod={(next) => void navigate({ search: next === "year" ? {} : { period: next }, replace: true })} />;
}
