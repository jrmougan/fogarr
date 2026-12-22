import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { VehicleEditPage } from "@/modules/vehicles/pages/vehicle-form-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/edit")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.vehicle.update"),
  component: VehicleEditRoute,
});

function VehicleEditRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <VehicleEditPage
      key={vehicleId}
      household={household}
      vehicleId={vehicleId}
      onDone={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId", params: { householdId: household.id, vehicleId } })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles", params: { householdId: household.id }, search: { garage: true }, replace: true })}
    />
  );
}
