import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { SettlementsPage } from "@/modules/expenses/pages/settlements-page";

export const Route = createFileRoute("/_app/h/$householdId/expenses/settlements/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.settlement.read"),
  component: SettlementsPageRoute,
});

function SettlementsPageRoute() {
  const { household } = Route.useRouteContext();
  return <SettlementsPage household={household} />;
}
