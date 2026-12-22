import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { CareSheetPage } from "@/modules/pets/pages/printable-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/care-sheet")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.pet.read"),
  component: CareSheetRoute,
});

function CareSheetRoute() {
  const { household } = Route.useRouteContext();
  const { petId } = Route.useParams();
  return <CareSheetPage household={household} petId={petId} />;
}
