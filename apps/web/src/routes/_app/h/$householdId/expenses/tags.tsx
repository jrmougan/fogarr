import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { TagsPage } from "@/modules/expenses/pages/tags-page";

export const Route = createFileRoute("/_app/h/$householdId/expenses/tags")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.tag.read"),
  component: TagsPageRoute,
});

function TagsPageRoute() {
  const { household } = Route.useRouteContext();
  return <TagsPage household={household} />;
}
