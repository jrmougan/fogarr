import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { OtherCostNewPage } from "@/modules/vehicles/pages/other-cost-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/other-costs/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: OtherCostNewRoute,
});

function OtherCostNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <OtherCostNewPage
      household={household}
      vehicleId={vehicleId}
      onSaved={(otherCostId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/other-costs/$otherCostId", params: { householdId: household.id, vehicleId, otherCostId }, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/other-costs", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
