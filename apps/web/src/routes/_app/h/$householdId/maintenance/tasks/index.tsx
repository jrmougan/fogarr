import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseTaskSearch } from "@/modules/maintenance/pages/search";
import { TaskListPage } from "@/modules/maintenance/pages/task-list-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/tasks/")({
  validateSearch: parseTaskSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.read"),
  component: TaskListRoute,
});

function TaskListRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <TaskListPage household={household} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
