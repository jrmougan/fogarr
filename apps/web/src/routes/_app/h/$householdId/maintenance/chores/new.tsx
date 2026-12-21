import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ChoreNewPage } from "@/modules/maintenance/pages/chore-form-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/chores/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.create"),
  component: ChoreNewRoute,
});

function ChoreNewRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  return <ChoreNewPage household={household} onDone={() => void navigate({ to: "/h/$householdId/maintenance/chores", params: { householdId: household.id } })} />;
}
