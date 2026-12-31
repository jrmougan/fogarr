import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { ExpenseNewPage } from "@/modules/expenses/pages/expense-form-pages";

// `?household=personal` preselecciona el hogar personal (RF-GAS-03 CA3); `?scan=1` lleva al ticket (RF-NUC-66).
export const Route = createFileRoute("/_app/h/$householdId/expenses/new")({
  validateSearch: (search): { household?: "personal"; scan?: 1 } => ({
    ...(search["household"] === "personal" ? { household: "personal" } : {}),
    ...(String(search["scan"]) === "1" ? { scan: 1 } : {}),
  }),
  component: ExpenseNewRoute,
});

function ExpenseNewRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const toHousehold = useCallback((householdId: string) => void navigate({ to: "/h/$householdId/expenses/new", params: { householdId }, search: ({ scan }) => (scan ? { scan } : {}), replace: true }), [navigate]);
  return (
    <ExpenseNewPage
      household={household}
      preferPersonal={search.household === "personal"}
      scan={search.scan === 1}
      onHousehold={toHousehold}
      onDuplicate={(expenseId) => void navigate({ to: "/h/$householdId/expenses/$expenseId", params: { householdId: household.id, expenseId } })}
      onDone={() => void navigate({ to: "/h/$householdId/expenses", params: { householdId: household.id } })}
    />
  );
}
