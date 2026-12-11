import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { RecurringRecreatePage } from "@/modules/expenses/pages/recurring-recreate-page";

// «Terminar y crear otra igual» (RF-GAS-51 CA12).
export const Route = createFileRoute("/_app/h/$householdId/expenses/recurring/$seriesId/recreate")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.recurring.manage"),
  component: RecurringRecreateRoute,
});

function RecurringRecreateRoute() {
  const { household } = Route.useRouteContext();
  const { seriesId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <RecurringRecreatePage household={household} seriesId={seriesId} onDone={() => void navigate({ to: "/h/$householdId/expenses/recurring", params: { householdId: household.id } })} />;
}
