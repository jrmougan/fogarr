import { createFileRoute } from "@tanstack/react-router";
import { ExpenseReviewPage } from "@/modules/expenses/pages/expense-form-pages";

// Revisión del ticket leído en segundo plano: destino del aviso «Ticket listo para revisar»
// (RF-GAS-75 CA2). Al guardar o volver, el detalle del gasto.
export const Route = createFileRoute("/_app/h/$householdId/expenses/$expenseId/review")({
  component: ExpenseReviewRoute,
});

function ExpenseReviewRoute() {
  const { household } = Route.useRouteContext();
  const { expenseId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <ExpenseReviewPage
      household={household}
      expenseId={expenseId}
      onDone={() => void navigate({ to: "/h/$householdId/expenses/$expenseId", params: { householdId: household.id, expenseId } })}
    />
  );
}
