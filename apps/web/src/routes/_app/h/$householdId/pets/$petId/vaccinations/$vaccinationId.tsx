import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { VaccinationPage } from "@/modules/pets/pages/health-record-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/vaccinations/$vaccinationId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.read"),
  component: VaccinationRoute,
});

function VaccinationRoute() {
  const { household } = Route.useRouteContext();
  const { petId, vaccinationId } = Route.useParams();
  const navigate = Route.useNavigate();
  const to = "/h/$householdId/pets/$petId";
  const params = { householdId: household.id, petId };
  return (
    <VaccinationPage
      key={vaccinationId}
      household={household}
      petId={petId}
      vaccinationId={vaccinationId}
      onSaved={() => void navigate({ to, params, search: { tab: "health", saved: true }, replace: true })}
      onClose={() => void navigate({ to, params, search: { tab: "health" }, replace: true })}
    />
  );
}
