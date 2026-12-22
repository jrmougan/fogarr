import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { PetsSettingsPage } from "@/modules/pets/pages/settings-page";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/settings")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.settings.manage"),
  component: PetsSettingsRoute,
});

function PetsSettingsRoute() {
  const { household } = Route.useRouteContext();
  return <PetsSettingsPage household={household} />;
}
