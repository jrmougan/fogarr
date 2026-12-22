import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { IssueNewPage } from "@/modules/vehicles/pages/issue-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/issues/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.log.create"),
  component: IssueNewRoute,
});

function IssueNewRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <IssueNewPage
      household={household}
      vehicleId={vehicleId}
      onSaved={(issueId) => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/issues/$issueId", params: { householdId: household.id, vehicleId, issueId }, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/issues", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
