import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { VehicleNewPage } from "@/modules/vehicles/pages/vehicle-form-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.vehicle.create"),
  component: VehicleNewRoute,
});

function VehicleNewRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  return (
    <VehicleNewPage
      household={household}
      onSaved={(vehicleId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId", params: { householdId: household.id, vehicleId } })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles", params: { householdId: household.id }, search: { garage: true } })}
    />
  );
}
