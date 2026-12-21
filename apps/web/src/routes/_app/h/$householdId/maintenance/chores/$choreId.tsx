import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ChoreEditPage } from "@/modules/maintenance/pages/chore-form-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/chores/$choreId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.read"),
  component: ChoreRoute,
});

function ChoreRoute() {
  const { household } = Route.useRouteContext();
  const { choreId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <ChoreEditPage household={household} choreId={choreId} onDone={() => void navigate({ to: "/h/$householdId/maintenance/chores", params: { householdId: household.id } })} />;
}
