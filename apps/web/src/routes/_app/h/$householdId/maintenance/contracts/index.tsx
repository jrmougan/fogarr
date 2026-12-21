import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseContractSearch } from "@/modules/maintenance/pages/search";
import { ContractListPage } from "@/modules/maintenance/pages/contract-list-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/contracts/")({
  validateSearch: parseContractSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.contract.read"),
  component: ContractListRoute,
});

function ContractListRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <ContractListPage household={household} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
