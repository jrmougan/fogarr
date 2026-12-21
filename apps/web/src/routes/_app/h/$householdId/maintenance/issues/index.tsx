import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseIssueSearch } from "@/modules/maintenance/pages/search";
import { IssueListPage } from "@/modules/maintenance/pages/issue-list-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/issues/")({
  validateSearch: parseIssueSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.issue.read"),
  component: IssueListRoute,
});

function IssueListRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <IssueListPage household={household} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
