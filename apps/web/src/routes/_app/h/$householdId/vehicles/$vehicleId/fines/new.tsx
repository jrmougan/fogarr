import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { FineNewPage } from "@/modules/vehicles/pages/fine-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/fines/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: FineNewRoute,
});

function FineNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <FineNewPage
      household={household}
      vehicleId={vehicleId}
      onSaved={(fineId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/fines/$fineId", params: { householdId: household.id, vehicleId, fineId }, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/fines", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
