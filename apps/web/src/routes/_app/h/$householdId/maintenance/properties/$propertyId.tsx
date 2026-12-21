import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { PropertyDetailPage } from "@/modules/maintenance/pages/property-pages";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/properties/$propertyId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.property.read"),
  component: PropertyRoute,
});

function PropertyRoute() {
  const { household, registry } = Route.useRouteContext();
  const { propertyId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <PropertyDetailPage household={household} registry={registry} propertyId={propertyId} onRemoved={() => void navigate({ to: "/h/$householdId/maintenance/properties", params: { householdId: household.id } })} />
  );
}
