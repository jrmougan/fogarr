import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { VaccinationNewPage } from "@/modules/pets/pages/health-record-pages";
import { parseNewRecordSearch } from "@/modules/pets/pages/search";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/vaccinations/new")({
  validateSearch: parseNewRecordSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.create"),
  component: VaccinationNewRoute,
});

function VaccinationNewRoute() {
  const { household } = Route.useRouteContext();
  const { petId } = Route.useParams();
  const { plan, visit } = Route.useSearch();
  const navigate = Route.useNavigate();
  const to = "/h/$householdId/pets/$petId";
  const params = { householdId: household.id, petId };
  return (
    <VaccinationNewPage
      household={household}
      petId={petId}
      planId={plan}
      visitId={visit}
      onSaved={() => void navigate({ to, params, search: { tab: "health", saved: true }, replace: true })}
      onClose={() => void navigate({ to, params, search: { tab: "health" }, replace: true })}
    />
  );
}
