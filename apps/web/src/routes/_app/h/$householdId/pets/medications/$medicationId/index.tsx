import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { MedicationPage } from "@/modules/pets/pages/medication-page";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/medications/$medicationId/")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.read"),
  component: MedicationRoute,
});

function MedicationRoute() {
  const { household } = Route.useRouteContext();
  const { medicationId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <MedicationPage
      key={medicationId}
      household={household}
      medicationId={medicationId}
      onRemoved={(petId) => void navigate({ to: "/h/$householdId/pets/$petId", params: { householdId: household.id, petId }, search: { tab: "health" }, replace: true })}
    />
  );
}
