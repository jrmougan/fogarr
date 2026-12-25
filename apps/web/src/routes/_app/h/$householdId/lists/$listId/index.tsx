import { createFileRoute } from "@tanstack/react-router";
import { parseTextSearch } from "@/core/components";
import { ListDetailPage } from "@/modules/lists/pages/list-detail-page";

// Fichero fino: la pantalla vive en `src/modules/lists/pages`.
export const Route = createFileRoute("/_app/h/$householdId/lists/$listId/")({
  // `?item=<id>`: el elemento que se resalta, al llegar desde un aviso.
  validateSearch: (search: Record<string, unknown>): { item?: string } => {
    const item = parseTextSearch(search["item"]);
    return item ? { item } : {};
  },
  component: ListDetailRoute,
});

function ListDetailRoute() {
  const { household } = Route.useRouteContext();
  const { listId } = Route.useParams();
  const { item } = Route.useSearch();
  // `key`: otra lista es otra pantalla (sin estado heredado de la anterior).
  return <ListDetailPage key={listId} household={household} listId={listId} highlightedItemId={item} />;
}
