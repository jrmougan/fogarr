import { createFileRoute } from "@tanstack/react-router";
import { TaxPage } from "@/modules/vehicles/pages/tax-pages";
import { parseRecordSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/taxes/$taxPaymentId")({
  validateSearch: parseRecordSearch,
  component: TaxRoute,
});

function TaxRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, taxPaymentId } = Route.useParams();
  const { edit = false } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <TaxPage
      key={taxPaymentId}
      household={household}
      vehicleId={vehicleId}
      taxPaymentId={taxPaymentId}
      editing={edit}
      onEditing={(editing) => void navigate({ search: editing ? { edit: true } : {}, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/taxes", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
