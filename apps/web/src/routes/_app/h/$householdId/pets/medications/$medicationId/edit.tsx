import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { MedicationEditPage } from "@/modules/pets/pages/medication-form-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/medications/$medicationId/edit")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.update"),
  component: MedicationEditRoute,
});

function MedicationEditRoute() {
  const { household } = Route.useRouteContext();
  const { medicationId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <MedicationEditPage key={medicationId} household={household} medicationId={medicationId} onDone={() => void navigate({ to: "/h/$householdId/pets/medications/$medicationId", params: { householdId: household.id, medicationId }, replace: true })} />;
}
