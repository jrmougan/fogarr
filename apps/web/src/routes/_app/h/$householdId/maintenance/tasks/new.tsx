import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parsePresetSearch } from "@/modules/maintenance/pages/search";
import { TaskNewPage } from "@/modules/maintenance/pages/task-form-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/tasks/new")({
  validateSearch: parsePresetSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.create"),
  component: TaskNewRoute,
});

function TaskNewRoute() {
  const { household } = Route.useRouteContext();
  const preset = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <TaskNewPage
      household={household}
      preset={preset}
      onSaved={(taskId) => void navigate({ to: "/h/$householdId/maintenance/tasks/$taskId", params: { householdId: household.id, taskId } })}
      onCancel={() => void navigate({ to: "/h/$householdId/maintenance/tasks", params: { householdId: household.id } })}
    />
  );
}
