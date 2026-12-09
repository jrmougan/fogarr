import { createFileRoute } from "@tanstack/react-router";
import { SettingsGeneralPage } from "@/core/components";

export const Route = createFileRoute("/_app/h/$householdId/settings/")({
  component: SettingsGeneralRoute,
});

function SettingsGeneralRoute() {
  const { household } = Route.useRouteContext();
  return <SettingsGeneralPage household={household} />;
}
