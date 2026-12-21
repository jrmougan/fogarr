import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { BillRedirectPage } from "@/modules/maintenance/pages/bill-redirect-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/go/contractBill/$billId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.contract.read"),
  component: BillRoute,
});

function BillRoute() {
  const { household } = Route.useRouteContext();
  const { billId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <BillRedirectPage household={household} billId={billId} onContract={(contractId) => void navigate({ to: "/h/$householdId/maintenance/contracts/$contractId", params: { householdId: household.id, contractId }, replace: true })} />;
}
