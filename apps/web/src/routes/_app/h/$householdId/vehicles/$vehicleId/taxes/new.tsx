import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { TaxNewPage } from "@/modules/vehicles/pages/tax-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/taxes/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: TaxNewRoute,
});

function TaxNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <TaxNewPage
      household={household}
      vehicleId={vehicleId}
      onSaved={(taxPaymentId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/taxes/$taxPaymentId", params: { householdId: household.id, vehicleId, taxPaymentId }, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/taxes", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
