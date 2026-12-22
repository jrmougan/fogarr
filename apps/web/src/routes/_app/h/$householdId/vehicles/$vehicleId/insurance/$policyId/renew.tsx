import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { PolicyRenewPage } from "@/modules/vehicles/pages/insurance-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/insurance/$policyId/renew")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: PolicyRenewRoute,
});

function PolicyRenewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, policyId } = Route.useParams();
  const navigate = Route.useNavigate();
  const open = (id: string) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/insurance/$policyId", params: { householdId: household.id, vehicleId, policyId: id }, replace: true });
  return <PolicyRenewPage household={household} vehicleId={vehicleId} policyId={policyId} onSaved={open} onCancel={() => open(policyId)} />;
}
