import { createFileRoute, Outlet } from "@tanstack/react-router";
import { SettingsLayout } from "@/core/components";

// Ajustes del hogar: pestañas según los permisos del miembro (RF-NUC-67).
export const Route = createFileRoute("/_app/h/$householdId/settings")({
  component: SettingsRoute,
});

function SettingsRoute() {
  const { household } = Route.useRouteContext();
  return (
    <SettingsLayout household={household}>
      <Outlet />
    </SettingsLayout>
  );
}
