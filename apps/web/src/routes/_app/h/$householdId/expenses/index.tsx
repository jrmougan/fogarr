import { createFileRoute } from "@tanstack/react-router";
import { expenseSearchSchema } from "@fogarr/module-expenses/domain/types";
import { ExpensesHomePage } from "@/modules/expenses/pages/expenses-home-page";

// Fichero fino: la pantalla vive en `src/modules/expenses/pages`. Los filtros van en la URL.
export const Route = createFileRoute("/_app/h/$householdId/expenses/")({
  validateSearch: (search) => expenseSearchSchema.parse(search),
  component: ExpensesHomeRoute,
});

function ExpensesHomeRoute() {
  const { household, registry } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <ExpensesHomePage household={household} registry={registry} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
