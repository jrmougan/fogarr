import { createFileRoute } from "@tanstack/react-router";
import { ExpenseDetailPage } from "@/modules/expenses/pages/expense-detail-page";

export const Route = createFileRoute("/_app/h/$householdId/expenses/$expenseId/")({
  component: ExpenseDetailRoute,
});

function ExpenseDetailRoute() {
  const { household, registry } = Route.useRouteContext();
  const { expenseId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <ExpenseDetailPage household={household} registry={registry} expenseId={expenseId} onRemoved={() => void navigate({ to: "/h/$householdId/expenses", params: { householdId: household.id } })} />;
}
