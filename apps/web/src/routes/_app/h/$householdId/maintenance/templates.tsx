import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { TemplateListPage } from "@/modules/maintenance/pages/template-list-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/templates")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.task.read"),
  component: TemplateListRoute,
});

function TemplateListRoute() {
  const { household } = Route.useRouteContext();
  return <TemplateListPage household={household} />;
}
