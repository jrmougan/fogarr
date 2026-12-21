import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parsePropertySearch } from "@/modules/maintenance/pages/search";
import { AssetNewPage } from "@/modules/maintenance/pages/asset-form-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/assets/new")({
  validateSearch: parsePropertySearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.asset.create"),
  component: AssetNewRoute,
});

function AssetNewRoute() {
  const { household } = Route.useRouteContext();
  const preset = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AssetNewPage
      household={household}
      preset={preset}
      onSaved={(assetId) => void navigate({ to: "/h/$householdId/maintenance/assets/$assetId", params: { householdId: household.id, assetId } })}
      onCancel={() => void navigate({ to: "/h/$householdId/maintenance/assets", params: { householdId: household.id } })}
    />
  );
}
