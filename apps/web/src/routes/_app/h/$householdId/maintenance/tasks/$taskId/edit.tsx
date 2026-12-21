import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { TaskEditPage } from "@/modules/maintenance/pages/task-form-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/tasks/$taskId/edit")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.update"),
  component: TaskEditRoute,
});

function TaskEditRoute() {
  const { household } = Route.useRouteContext();
  const { taskId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <TaskEditPage household={household} taskId={taskId} onDone={() => void navigate({ to: "/h/$householdId/maintenance/tasks/$taskId", params: { householdId: household.id, taskId } })} />;
}
