import { createFileRoute } from "@tanstack/react-router";
import { ShopPage } from "@/modules/lists/pages/shop-page";

// Fichero fino: la pantalla vive en `src/modules/lists/pages`. Sin cabecera ni navegación (RF-LIS-19).
export const Route = createFileRoute("/_app/h/$householdId/lists/$listId/shop")({
  staticData: { fullScreen: true },
  component: ShopRoute,
});

function ShopRoute() {
  const { household } = Route.useRouteContext();
  const { listId } = Route.useParams();
  return <ShopPage key={listId} household={household} listId={listId} />;
}
