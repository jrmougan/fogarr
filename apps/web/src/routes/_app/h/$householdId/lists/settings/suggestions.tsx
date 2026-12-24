import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { HiddenSuggestionsPage } from "@/modules/lists/pages/hidden-suggestions-page";

export const Route = createFileRoute("/_app/h/$householdId/lists/settings/suggestions")({
  beforeLoad: ({ context }) => requirePermission(context.household, "lists.item.update"),
  component: HiddenSuggestionsRoute,
});

function HiddenSuggestionsRoute() {
  const { household } = Route.useRouteContext();
  return <HiddenSuggestionsPage household={household} />;
}
