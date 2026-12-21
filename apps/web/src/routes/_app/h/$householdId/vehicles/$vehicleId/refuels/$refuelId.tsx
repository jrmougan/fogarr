import { createFileRoute } from "@tanstack/react-router";
import { RefuelDetailPage } from "@/modules/vehicles/pages/refuel-form-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/refuels/$refuelId")({
  component: RefuelRoute,
});

function RefuelRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, refuelId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <RefuelDetailPage key={refuelId} household={household} vehicleId={vehicleId} refuelId={refuelId} onRemoved={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/refuels", params: { householdId: household.id, vehicleId }, replace: true })} />;
}
