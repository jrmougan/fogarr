import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { RefuelNewPage } from "@/modules/vehicles/pages/refuel-form-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/refuels/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.log.create"),
  component: RefuelNewRoute,
});

function RefuelNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <RefuelNewPage
      household={household}
      vehicleId={vehicleId}
      onVehicle={(next) => void navigate({ params: { householdId: household.id, vehicleId: next }, replace: true })}
      onSaved={(next, search) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/refuels", params: { householdId: household.id, vehicleId: next }, search, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId", params: { householdId: household.id, vehicleId } })}
    />
  );
}
