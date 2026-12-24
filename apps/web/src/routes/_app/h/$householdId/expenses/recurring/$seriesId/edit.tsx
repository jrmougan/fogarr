import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { RecurringEditPage } from "@/modules/expenses/pages/recurring-edit-page";

// Editar una serie (RF-GAS-52).
export const Route = createFileRoute("/_app/h/$householdId/expenses/recurring/$seriesId/edit")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.recurring.manage"),
  component: RecurringEditRoute,
});

function RecurringEditRoute() {
  const { household } = Route.useRouteContext();
  const { seriesId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <RecurringEditPage key={seriesId} household={household} seriesId={seriesId} onDone={() => void navigate({ to: "/h/$householdId/expenses/recurring", params: { householdId: household.id } })} />;
}
