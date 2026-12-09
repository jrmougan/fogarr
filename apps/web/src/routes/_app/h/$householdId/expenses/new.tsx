import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { ExpenseNewPage } from "@/modules/expenses/pages/expense-form-pages";

// `?household=personal` preselecciona el hogar personal (RF-GAS-03 CA3).
export const Route = createFileRoute("/_app/h/$householdId/expenses/new")({
  validateSearch: (search): { household?: "personal" } => (search["household"] === "personal" ? { household: "personal" } : {}),
  component: ExpenseNewRoute,
});

function ExpenseNewRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const toHousehold = useCallback((householdId: string) => void navigate({ to: "/h/$householdId/expenses/new", params: { householdId }, search: {}, replace: true }), [navigate]);
  return (
    <ExpenseNewPage
      household={household}
      preferPersonal={search.household === "personal"}
      onHousehold={toHousehold}
      onDone={() => void navigate({ to: "/h/$householdId/expenses", params: { householdId: household.id } })}
    />
  );
}
