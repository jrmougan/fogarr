import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ImportPage } from "@/modules/expenses/pages/import-page";

// Fichero fino: la pantalla vive en `src/modules/expenses/pages`.
export const Route = createFileRoute("/_app/h/$householdId/expenses/import")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.import.run"),
  component: ImportPageRoute,
});

function ImportPageRoute() {
  const { household } = Route.useRouteContext();
  return <ImportPage household={household} />;
}
