import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { PolicyNewPage } from "@/modules/vehicles/pages/insurance-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/insurance/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: PolicyNewRoute,
});

function PolicyNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <PolicyNewPage
      household={household}
      vehicleId={vehicleId}
      onSaved={(policyId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/insurance/$policyId", params: { householdId: household.id, vehicleId, policyId }, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/insurance", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
