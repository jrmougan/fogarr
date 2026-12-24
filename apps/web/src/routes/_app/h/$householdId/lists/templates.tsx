import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { TemplatesPage } from "@/modules/lists/pages/templates-page";

export const Route = createFileRoute("/_app/h/$householdId/lists/templates")({
  beforeLoad: ({ context }) => requirePermission(context.household, "lists.list.read"),
  component: TemplatesRoute,
});

function TemplatesRoute() {
  const { household } = Route.useRouteContext();
  return <TemplatesPage household={household} />;
}
