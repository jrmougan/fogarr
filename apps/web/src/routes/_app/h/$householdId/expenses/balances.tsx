import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { BalancesPage } from "@/modules/expenses/pages/balances-page";

export const Route = createFileRoute("/_app/h/$householdId/expenses/balances")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.balance.read"),
  component: BalancesPageRoute,
});

function BalancesPageRoute() {
  const { household } = Route.useRouteContext();
  return <BalancesPage household={household} />;
}
