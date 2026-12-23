import { createFileRoute } from "@tanstack/react-router";
import { expenseSearchSchema } from "@fogarr/module-expenses/domain/types";
import { parseTextSearch } from "@/core/components";
import { ExpensesHomePage } from "@/modules/expenses/pages/expenses-home-page";

// Fichero fino: la pantalla vive en `src/modules/expenses/pages`. Los filtros van en la URL.
export const Route = createFileRoute("/_app/h/$householdId/expenses/")({
  // `?q=2026` llega del enrutador como número y el esquema solo admite texto.
  validateSearch: (search) => expenseSearchSchema.parse({ ...search, q: parseTextSearch(search["q"], 200) }),
  component: ExpensesHomeRoute,
});

function ExpensesHomeRoute() {
  const { household, registry } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <ExpensesHomePage household={household} registry={registry} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
