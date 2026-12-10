import { createFileRoute } from "@tanstack/react-router";
import { ArchivedListsPage } from "@/modules/lists/pages/archived-lists-page";

// Fichero fino: la pantalla vive en `src/modules/lists/pages`.
export const Route = createFileRoute("/_app/h/$householdId/lists/archived")({
  component: ArchivedListsRoute,
});

function ArchivedListsRoute() {
  const { household } = Route.useRouteContext();
  return <ArchivedListsPage household={household} />;
}
