import { createFileRoute } from "@tanstack/react-router";
import { ExpenseNewPage } from "@/modules/expenses/pages/expense-form-pages";

export const Route = createFileRoute("/_app/h/$householdId/expenses/new")({
  component: ExpenseNewRoute,
});

function ExpenseNewRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  return <ExpenseNewPage household={household} onDone={() => void navigate({ to: "/h/$householdId/expenses", params: { householdId: household.id } })} />;
}
