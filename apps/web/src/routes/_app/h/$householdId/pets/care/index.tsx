import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { CarePage } from "@/modules/pets/pages/care-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/care/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.care.read"),
  component: CareRoute,
});

function CareRoute() {
  const { household } = Route.useRouteContext();
  return <CarePage household={household} />;
}
