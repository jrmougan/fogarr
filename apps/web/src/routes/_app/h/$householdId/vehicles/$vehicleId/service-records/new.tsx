import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseServiceRecordNewSearch } from "@/modules/vehicles/pages/issue-search";
import { ServiceRecordNewPage } from "@/modules/vehicles/pages/service-record-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/service-records/new")({
  validateSearch: parseServiceRecordNewSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.record.create"),
  component: ServiceRecordNewRoute,
});

function ServiceRecordNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const { plan, issue } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ServiceRecordNewPage
      household={household}
      vehicleId={vehicleId}
      planId={plan}
      issueId={issue}
      onSaved={(serviceRecordId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/service-records/$serviceRecordId", params: { householdId: household.id, vehicleId, serviceRecordId }, replace: true })}
      onCancel={() =>
        void (issue
          ? navigate({ to: "/h/$householdId/vehicles/$vehicleId/issues/$issueId", params: { householdId: household.id, vehicleId, issueId: issue }, replace: true })
          : navigate({ to: "/h/$householdId/vehicles/$vehicleId/service-records", params: { householdId: household.id, vehicleId }, replace: true }))
      }
    />
  );
}
