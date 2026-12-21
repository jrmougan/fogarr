import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ChoreListPage } from "@/modules/maintenance/pages/chore-list-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/chores/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.read"),
  component: ChoreListRoute,
});

function ChoreListRoute() {
  const { household } = Route.useRouteContext();
  return <ChoreListPage household={household} />;
}
