import { createFileRoute } from "@tanstack/react-router";
import { ListDetailPage } from "@/modules/lists/pages/list-detail-page";

// Fichero fino: la pantalla vive en `src/modules/lists/pages`.
export const Route = createFileRoute("/_app/h/$householdId/lists/$listId/")({
  component: ListDetailRoute,
});

function ListDetailRoute() {
  const { household } = Route.useRouteContext();
  const { listId } = Route.useParams();
  // `key`: otra lista es otra pantalla (sin estado heredado de la anterior).
  return <ListDetailPage key={listId} household={household} listId={listId} />;
}
