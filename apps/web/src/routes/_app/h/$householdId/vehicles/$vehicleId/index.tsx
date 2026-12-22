import { createFileRoute } from "@tanstack/react-router";
import { parseVehicleSearch } from "@/modules/vehicles/pages/search";
import { VehicleDetailPage } from "@/modules/vehicles/pages/vehicle-detail-page";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/")({
  validateSearch: parseVehicleSearch,
  component: VehicleRoute,
});

function VehicleRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const { tab = "summary" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <VehicleDetailPage
      household={household}
      vehicleId={vehicleId}
      tab={tab}
      onTab={(next) => void navigate({ search: next === "summary" ? {} : { tab: next }, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles", params: { householdId: household.id }, search: { garage: true }, replace: true })}
    />
  );
}
