import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { AislesPage } from "@/modules/lists/pages/aisles-page";

export const Route = createFileRoute("/_app/h/$householdId/lists/settings/aisles")({
  beforeLoad: ({ context }) => requirePermission(context.household, "lists.aisle.manage"),
  component: AislesRoute,
});

function AislesRoute() {
  const { household } = Route.useRouteContext();
  return <AislesPage household={household} />;
}
