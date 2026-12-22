import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { VehiclesSettingsPage } from "@/modules/vehicles/pages/settings-page";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/settings")({
  beforeLoad: ({ context }) => requirePermission(context.household, "vehicles.settings.manage"),
  component: VehiclesSettingsRoute,
});

function VehiclesSettingsRoute() {
  const { household } = Route.useRouteContext();
  return <VehiclesSettingsPage household={household} />;
}
