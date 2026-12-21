import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { IssueDetailPage } from "@/modules/maintenance/pages/issue-detail-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/issues/$issueId/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.issue.read"),
  component: IssueRoute,
});

function IssueRoute() {
  const { household } = Route.useRouteContext();
  const { issueId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <IssueDetailPage household={household} issueId={issueId} onRemoved={() => void navigate({ to: "/h/$householdId/maintenance/issues", params: { householdId: household.id } })} />;
}
