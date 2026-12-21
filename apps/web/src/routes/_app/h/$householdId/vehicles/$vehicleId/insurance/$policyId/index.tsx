import { createFileRoute } from "@tanstack/react-router";
import { PolicyPage } from "@/modules/vehicles/pages/insurance-pages";
import { parseRecordSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/insurance/$policyId/")({
  validateSearch: parseRecordSearch,
  component: PolicyRoute,
});

function PolicyRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, policyId } = Route.useParams();
  const { edit = false } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <PolicyPage
      key={policyId}
      household={household}
      vehicleId={vehicleId}
      policyId={policyId}
      editing={edit}
      onEditing={(editing) => void navigate({ search: editing ? { edit: true } : {}, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/insurance", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
