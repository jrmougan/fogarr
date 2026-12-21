import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parsePresetSearch } from "@/modules/maintenance/pages/search";
import { IssueNewPage } from "@/modules/maintenance/pages/issue-form-pages";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/issues/new")({
  validateSearch: parsePresetSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.issue.create"),
  component: IssueNewRoute,
});

function IssueNewRoute() {
  const { household } = Route.useRouteContext();
  const preset = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <IssueNewPage
      household={household}
      preset={preset}
      onSaved={(issueId) => void navigate({ to: "/h/$householdId/maintenance/issues/$issueId", params: { householdId: household.id, issueId } })}
      onCancel={() => void navigate({ to: "/h/$householdId/maintenance/issues", params: { householdId: household.id } })}
    />
  );
}
