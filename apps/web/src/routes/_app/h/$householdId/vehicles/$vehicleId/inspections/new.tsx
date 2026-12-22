import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { InspectionNewPage } from "@/modules/vehicles/pages/inspection-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/inspections/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: InspectionNewRoute,
});

function InspectionNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <InspectionNewPage
      household={household}
      vehicleId={vehicleId}
      onSaved={(inspectionId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/inspections/$inspectionId", params: { householdId: household.id, vehicleId, inspectionId }, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/inspections", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
