import { createFileRoute } from "@tanstack/react-router";
import { ExpenseEditPage } from "@/modules/expenses/pages/expense-form-pages";

export const Route = createFileRoute("/_app/h/$householdId/expenses/$expenseId/edit")({
  component: ExpenseEditRoute,
});

function ExpenseEditRoute() {
  const { household } = Route.useRouteContext();
  const { expenseId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <ExpenseEditPage
      household={household}
      expenseId={expenseId}
      onDone={() => void navigate({ to: "/h/$householdId/expenses/$expenseId", params: { householdId: household.id, expenseId } })}
    />
  );
}
