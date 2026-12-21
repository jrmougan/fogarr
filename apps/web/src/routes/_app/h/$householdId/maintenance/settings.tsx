import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { MaintenanceSettingsPage } from "@/modules/maintenance/pages/settings-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/settings")({
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.property.update"),
  component: MaintenanceSettingsRoute,
});

function MaintenanceSettingsRoute() {
  const { household } = Route.useRouteContext();
  return <MaintenanceSettingsPage household={household} />;
}
