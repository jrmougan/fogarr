import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { AddToListPage } from "@/modules/lists/pages/add-to-list-page";

// Fichero fino: la pantalla vive en `src/modules/lists/pages`.
export const Route = createFileRoute("/_app/h/$householdId/lists/add")({
  beforeLoad: ({ context }) => requirePermission(context.household, "lists.item.create"),
  component: AddToListRoute,
});

function AddToListRoute() {
  const { household } = Route.useRouteContext();
  return <AddToListPage key={household.id} household={household} />;
}
