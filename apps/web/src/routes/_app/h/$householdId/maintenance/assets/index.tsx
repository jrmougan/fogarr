import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseAssetSearch } from "@/modules/maintenance/pages/search";
import { AssetListPage } from "@/modules/maintenance/pages/asset-list-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/assets/")({
  validateSearch: parseAssetSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.asset.read"),
  component: AssetListRoute,
});

function AssetListRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <AssetListPage household={household} search={search} onSearch={(next) => void navigate({ search: next, replace: true })} />;
}
