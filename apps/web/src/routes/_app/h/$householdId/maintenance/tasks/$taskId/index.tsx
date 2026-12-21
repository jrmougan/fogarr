import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { TaskDetailPage } from "@/modules/maintenance/pages/task-detail-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/tasks/$taskId/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.read"),
  component: TaskRoute,
});

function TaskRoute() {
  const { household } = Route.useRouteContext();
  const { taskId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <TaskDetailPage household={household} taskId={taskId} onRemoved={() => void navigate({ to: "/h/$householdId/maintenance/tasks", params: { householdId: household.id } })} />;
}
