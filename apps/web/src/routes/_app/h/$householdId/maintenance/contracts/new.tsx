import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parsePropertySearch } from "@/modules/maintenance/pages/search";
import { ContractNewPage } from "@/modules/maintenance/pages/contract-form-pages";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/contracts/new")({
  validateSearch: parsePropertySearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.contract.create"),
  component: ContractNewRoute,
});

function ContractNewRoute() {
  const { household } = Route.useRouteContext();
  const preset = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ContractNewPage
      household={household}
      preset={preset}
      onSaved={(contractId) => void navigate({ to: "/h/$householdId/maintenance/contracts/$contractId", params: { householdId: household.id, contractId } })}
      onCancel={() => void navigate({ to: "/h/$householdId/maintenance/contracts", params: { householdId: household.id } })}
    />
  );
}
