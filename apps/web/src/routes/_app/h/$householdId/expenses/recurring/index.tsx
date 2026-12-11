import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { RecurringPage } from "@/modules/expenses/pages/recurring-page";

export const Route = createFileRoute("/_app/h/$householdId/expenses/recurring/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.recurring.read"),
  component: RecurringPageRoute,
});

function RecurringPageRoute() {
  const { household } = Route.useRouteContext();
  return <RecurringPage household={household} />;
}
