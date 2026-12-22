import { createFileRoute } from "@tanstack/react-router";
import { OtherCostPage } from "@/modules/vehicles/pages/other-cost-pages";
import { parseRecordSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/other-costs/$otherCostId")({
  validateSearch: parseRecordSearch,
  component: OtherCostRoute,
});

function OtherCostRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, otherCostId } = Route.useParams();
  const { edit = false } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <OtherCostPage
      key={otherCostId}
      household={household}
      vehicleId={vehicleId}
      otherCostId={otherCostId}
      editing={edit}
      onEditing={(editing) => void navigate({ search: editing ? { edit: true } : {}, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/other-costs", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
