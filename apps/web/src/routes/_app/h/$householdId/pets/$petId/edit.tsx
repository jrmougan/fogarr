import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { PetEditPage } from "@/modules/pets/pages/pet-form-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/edit")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.pet.update"),
  component: PetEditRoute,
});

function PetEditRoute() {
  const { household } = Route.useRouteContext();
  const { petId } = Route.useParams();
  const navigate = Route.useNavigate();
  const to = "/h/$householdId/pets/$petId";
  const params = { householdId: household.id, petId };
  return (
    <PetEditPage
      household={household}
      petId={petId}
      onSaved={() => void navigate({ to, params, search: { saved: true }, replace: true })}
      onCancel={() => void navigate({ to, params })}
      // De vuelta en casa nada se reactiva solo: se abre «Salud», donde están sus pautas.
      onStatus={(status) => void navigate({ to, params, search: status === "ACTIVE" ? { tab: "health", saved: true } : { saved: true }, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/pets", params: { householdId: household.id }, replace: true })}
    />
  );
}
