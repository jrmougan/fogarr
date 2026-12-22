import { createFileRoute } from "@tanstack/react-router";
import { IssuePage } from "@/modules/vehicles/pages/issue-pages";
import { parseRecordSearch } from "@/modules/vehicles/pages/service-search";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/issues/$issueId")({
  validateSearch: parseRecordSearch,
  component: IssueRoute,
});

function IssueRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId, issueId } = Route.useParams();
  const { edit = false } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <IssuePage
      key={issueId}
      household={household}
      vehicleId={vehicleId}
      issueId={issueId}
      editing={edit}
      onEditing={(editing) => void navigate({ search: editing ? { edit: true } : {}, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/vehicles/$vehicleId/issues", params: { householdId: household.id, vehicleId }, replace: true })}
    />
  );
}
