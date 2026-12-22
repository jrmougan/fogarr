import { createFileRoute } from "@tanstack/react-router";
import { FinePage } from "@/modules/vehicles/pages/fine-pages";
import { parseRecordSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/fines/$fineId")({
  validateSearch: parseRecordSearch,
  component: FineRoute,
});

function FineRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, fineId } = Route.useParams();
  const { edit = false } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <FinePage
      key={fineId}
      household={household}
      vehicleId={vehicleId}
      fineId={fineId}
      editing={edit}
      onEditing={(editing) => void navigate({ search: editing ? { edit: true } : {}, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/fines", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
