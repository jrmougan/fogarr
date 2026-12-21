import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { AssetEditPage } from "@/modules/maintenance/pages/asset-form-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/assets/$assetId/edit")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.asset.update"),
  component: AssetEditRoute,
});

function AssetEditRoute() {
  const { household } = Route.useRouteContext();
  const { assetId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <AssetEditPage household={household} assetId={assetId} onDone={() => void navigate({ to: "/h/$householdId/maintenance/assets/$assetId", params: { householdId: household.id, assetId } })} />;
}
