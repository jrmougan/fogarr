import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { PetNewPage } from "@/modules/pets/pages/pet-form-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.pet.create"),
  component: PetNewRoute,
});

function PetNewRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  return (
    <PetNewPage
      household={household}
      onSaved={(petId) => void navigate({ to: "/h/$householdId/pets/$petId", params: { householdId: household.id, petId }, search: { saved: true }, replace: true })}
      onCancel={() => void navigate({ to: "/h/$householdId/pets", params: { householdId: household.id } })}
    />
  );
}
