import { createFileRoute } from "@tanstack/react-router";
import { SettingsMembersPage } from "@/core/components";

export const Route = createFileRoute("/_app/h/$householdId/settings/members")({
  component: SettingsMembersRoute,
});

function SettingsMembersRoute() {
  const { household } = Route.useRouteContext();
  return <SettingsMembersPage household={household} />;
}
