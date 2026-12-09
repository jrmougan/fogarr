import { createFileRoute, notFound } from "@tanstack/react-router";
import { canSeeInvites, SettingsInvitesPage } from "@/core/components";

// Sin rol para invitar, la sección no existe (RF-NUC-67). Con el hogar archivado sigue
// existiendo para listar y revocar (RF-NUC-46).
export const Route = createFileRoute("/_app/h/$householdId/settings/invites")({
  beforeLoad: ({ context }) => {
    if (!canSeeInvites(context.household)) throw notFound();
  },
  component: SettingsInvitesRoute,
});

function SettingsInvitesRoute() {
  const { household } = Route.useRouteContext();
  return <SettingsInvitesPage household={household} />;
}
