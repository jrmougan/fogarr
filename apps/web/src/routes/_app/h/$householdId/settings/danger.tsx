import { createFileRoute } from "@tanstack/react-router";
import { SettingsDangerPage } from "@/core/components";

export const Route = createFileRoute("/_app/h/$householdId/settings/danger")({
  component: SettingsDangerRoute,
});

function SettingsDangerRoute() {
  const { household } = Route.useRouteContext();
  return <SettingsDangerPage household={household} />;
}
