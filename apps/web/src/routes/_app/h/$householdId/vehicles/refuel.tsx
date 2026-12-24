import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { RefuelStartPage } from "@/modules/vehicles/pages/refuel-start-page";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/refuel")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.log.create"),
  component: RefuelStartRoute,
});

function RefuelStartRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  return (
    <RefuelStartPage
      household={household}
      // `replace`: «atrás» vuelve a donde se estaba, no a esta pantalla, que reenviaría otra vez.
      onOnly={(vehicleId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/refuels/new", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
