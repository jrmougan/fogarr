import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { WarrantyRedirectPage } from "@/modules/maintenance/pages/warranty-redirect-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/go/warranty/$warrantyId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.asset.read"),
  component: WarrantyRedirectRoute,
});

function WarrantyRedirectRoute() {
  const { household } = Route.useRouteContext();
  const { warrantyId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <WarrantyRedirectPage household={household} warrantyId={warrantyId} onAsset={(assetId) => void navigate({ to: "/h/$householdId/maintenance/assets/$assetId", params: { householdId: household.id, assetId }, replace: true })} />
  );
}
