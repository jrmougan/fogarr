import { createFileRoute } from "@tanstack/react-router";
import { isMonth } from "@fogarr/module-expenses/domain/budgets";
import { requirePermission } from "@/core/household";
import { BudgetsPage } from "@/modules/expenses/pages/budgets-page";

// Fichero fino: la pantalla vive en `src/modules/expenses/pages`. El mes va en la URL.
export const Route = createFileRoute("/_app/h/$householdId/expenses/budgets")({
  validateSearch: (search): { month?: string } => (typeof search["month"] === "string" && isMonth(search["month"]) ? { month: search["month"] } : {}),
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.budget.read"),
  component: BudgetsPageRoute,
});

function BudgetsPageRoute() {
  const { household } = Route.useRouteContext();
  const { month } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <BudgetsPage household={household} month={month} onMonth={(next) => void navigate({ search: next ? { month: next } : {} })} />;
}
