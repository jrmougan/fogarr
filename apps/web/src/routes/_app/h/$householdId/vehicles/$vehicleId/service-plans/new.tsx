import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ServicePlanNewPage } from "@/modules/vehicles/pages/service-plan-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/service-plans/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: ServicePlanNewRoute,
});

function ServicePlanNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  const open = (plan?: string) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/service-plans", params: { householdId: household.id, vehicleId }, search: plan ? { plan } : {}, replace: true });
  return <ServicePlanNewPage household={household} vehicleId={vehicleId} onSaved={open} onCancel={() => open()} />;
}
