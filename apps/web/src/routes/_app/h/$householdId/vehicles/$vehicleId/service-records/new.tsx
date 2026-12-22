import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ServiceRecordNewPage } from "@/modules/vehicles/pages/service-record-pages";
import { parsePlanSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/service-records/new")({
  validateSearch: parsePlanSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: ServiceRecordNewRoute,
});

function ServiceRecordNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const { plan } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ServiceRecordNewPage
      household={household}
      vehicleId={vehicleId}
      planId={plan}
      onSaved={(serviceRecordId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/service-records/$serviceRecordId", params: { householdId: household.id, vehicleId, serviceRecordId }, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/service-records", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
