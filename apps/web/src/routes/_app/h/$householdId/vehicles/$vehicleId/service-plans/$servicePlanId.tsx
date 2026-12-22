import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ServicePlanEditPage } from "@/modules/vehicles/pages/service-plan-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/service-plans/$servicePlanId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.update"),
  component: ServicePlanEditRoute,
});

function ServicePlanEditRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, servicePlanId } = Route.useParams();
  const navigate = Route.useNavigate();
  const open = (plan?: string) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/service-plans", params: { householdId: household.id, vehicleId }, search: plan ? { plan } : {}, replace: true });
  return <ServicePlanEditPage household={household} vehicleId={vehicleId} planId={servicePlanId} onSaved={open} onRemoved={() => open()} onCancel={() => open(servicePlanId)} />;
}
