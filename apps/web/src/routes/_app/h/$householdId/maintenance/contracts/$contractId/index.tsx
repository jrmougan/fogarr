import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ContractDetailPage } from "@/modules/maintenance/pages/contract-detail-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/contracts/$contractId/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.contract.read"),
  component: ContractRoute,
});

function ContractRoute() {
  const { household } = Route.useRouteContext();
  const { contractId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <ContractDetailPage household={household} contractId={contractId} onRemoved={() => void navigate({ to: "/h/$householdId/maintenance/contracts", params: { householdId: household.id } })} />;
}
