import { createFileRoute } from "@tanstack/react-router";
import { InspectionPage } from "@/modules/vehicles/pages/inspection-pages";
import { parseRecordSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/inspections/$inspectionId")({
  validateSearch: parseRecordSearch,
  component: InspectionRoute,
});

function InspectionRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, inspectionId } = Route.useParams();
  const { edit = false } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <InspectionPage
      key={inspectionId}
      household={household}
      vehicleId={vehicleId}
      inspectionId={inspectionId}
      editing={edit}
      onEditing={(editing) => void navigate({ search: editing ? { edit: true } : {}, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/inspections", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
