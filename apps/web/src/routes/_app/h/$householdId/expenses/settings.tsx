import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ExpensesSettingsPage } from "@/modules/expenses/pages/expenses-settings-page";

export const Route = createFileRoute("/_app/h/$householdId/expenses/settings")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.settings.manage"),
  component: ExpensesSettingsPageRoute,
});

function ExpensesSettingsPageRoute() {
  const { household } = Route.useRouteContext();
  return <ExpensesSettingsPage household={household} />;
}
