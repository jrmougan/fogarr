import { createFileRoute } from "@tanstack/react-router";
import { ServiceRecordPage } from "@/modules/vehicles/pages/service-record-pages";
import { parseRecordSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/service-records/$serviceRecordId")({
  validateSearch: parseRecordSearch,
  component: ServiceRecordRoute,
});

function ServiceRecordRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, serviceRecordId } = Route.useParams();
  const { edit = false } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ServiceRecordPage
      key={serviceRecordId}
      household={household}
      vehicleId={vehicleId}
      serviceRecordId={serviceRecordId}
      editing={edit}
      onEditing={(editing) => void navigate({ search: editing ? { edit: true } : {}, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/service-records", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
