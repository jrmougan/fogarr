import { createFileRoute, useRouter } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { EntityRedirectPage } from "@/modules/pets/pages/entity-redirect-page";

// Entrada desde un gasto o la actividad: solo se conoce la compra; el servidor dice qué suministro es.
export const Route = createFileRoute("/_app/h/$householdId/pets/supply-purchases/$purchaseId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.supply.read"),
  component: SupplyPurchaseRoute,
});

function SupplyPurchaseRoute() {
  const { household } = Route.useRouteContext();
  const { purchaseId } = Route.useParams();
  const router = useRouter();
  return <EntityRedirectPage household={household} entityType="supplyPurchase" entityId={purchaseId} onFound={(path) => router.history.replace(`/h/${household.id}${path}`)} />;
}
