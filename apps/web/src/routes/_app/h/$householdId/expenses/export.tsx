import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ExportPage } from "@/modules/expenses/pages/export-page";

// Fichero fino: la pantalla vive en `src/modules/expenses/pages`.
export const Route = createFileRoute("/_app/h/$householdId/expenses/export")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.export.run"),
  component: ExportPageRoute,
});

function ExportPageRoute() {
  const { household } = Route.useRouteContext();
  return <ExportPage household={household} />;
}
