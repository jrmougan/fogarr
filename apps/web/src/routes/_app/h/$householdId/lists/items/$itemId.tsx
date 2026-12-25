import { createFileRoute, useRouter } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ItemRedirectPage } from "@/modules/lists/pages/item-redirect-page";

// Entrada desde un aviso o un recordatorio: solo se conoce el elemento; el servidor dice en qué lista está.
export const Route = createFileRoute("/_app/h/$householdId/lists/items/$itemId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "lists.list.read"),
  component: ListItemRoute,
});

function ListItemRoute() {
  const { household } = Route.useRouteContext();
  const { itemId } = Route.useParams();
  const router = useRouter();
  return <ItemRedirectPage household={household} itemId={itemId} onFound={(path) => router.history.replace(path)} />;
}
