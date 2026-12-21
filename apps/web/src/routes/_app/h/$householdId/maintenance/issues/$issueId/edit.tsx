import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { IssueEditPage } from "@/modules/maintenance/pages/issue-form-pages";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/issues/$issueId/edit")({
  // Basta con verla: quien la abrió también puede editarla, y eso lo dice `canUpdate`.
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.issue.read"),
  component: IssueEditRoute,
});

function IssueEditRoute() {
  const { household } = Route.useRouteContext();
  const { issueId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <IssueEditPage household={household} issueId={issueId} onDone={() => void navigate({ to: "/h/$householdId/maintenance/issues/$issueId", params: { householdId: household.id, issueId } })} />;
}
