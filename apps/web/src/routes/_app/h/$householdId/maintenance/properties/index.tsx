import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { PropertyListPage } from "@/modules/maintenance/pages/property-pages";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/properties/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.property.read"),
  component: PropertyListRoute,
});

function PropertyListRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  return <PropertyListPage household={household} onOpen={(propertyId) => void navigate({ to: "/h/$householdId/maintenance/properties/$propertyId", params: { householdId: household.id, propertyId } })} />;
}
