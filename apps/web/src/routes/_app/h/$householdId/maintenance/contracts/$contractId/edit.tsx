import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { ContractEditPage } from "@/modules/maintenance/pages/contract-form-pages";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/contracts/$contractId/edit")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.contract.update"),
  component: ContractEditRoute,
});

function ContractEditRoute() {
  const { household } = Route.useRouteContext();
  const { contractId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <ContractEditPage household={household} contractId={contractId} onDone={() => void navigate({ to: "/h/$householdId/maintenance/contracts/$contractId", params: { householdId: household.id, contractId } })} />;
}
