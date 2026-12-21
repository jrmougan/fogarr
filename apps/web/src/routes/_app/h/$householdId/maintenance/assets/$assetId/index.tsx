import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseAssetTab } from "@/modules/maintenance/pages/search";
import { AssetDetailPage } from "@/modules/maintenance/pages/asset-detail-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/assets/$assetId/")({
  validateSearch: parseAssetTab,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.asset.read"),
  component: AssetRoute,
});

function AssetRoute() {
  const { household, registry } = Route.useRouteContext();
  const { assetId } = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AssetDetailPage
      household={household}
      registry={registry}
      assetId={assetId}
      tab={tab ?? "summary"}
      onTab={(next) => void navigate({ search: next === "summary" ? {} : { tab: next }, replace: true })}
      onOpen={(id) => void navigate({ to: "/h/$householdId/maintenance/assets/$assetId", params: { householdId: household.id, assetId: id } })}
      onRemoved={() => void navigate({ to: "/h/$householdId/maintenance/assets", params: { householdId: household.id } })}
    />
  );
}
