import { createFileRoute } from "@tanstack/react-router";
import { ListsHomePage } from "@/modules/lists/pages/lists-home-page";

// Fichero fino: la pantalla vive en `src/modules/lists/pages`.
export const Route = createFileRoute("/_app/h/$householdId/lists/")({
  component: ListsHomeRoute,
});

function ListsHomeRoute() {
  const { household } = Route.useRouteContext();
  return <ListsHomePage household={household} />;
}
