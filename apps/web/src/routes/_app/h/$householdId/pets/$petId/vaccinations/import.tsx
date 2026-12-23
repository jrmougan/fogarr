import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { VaccinationsImportPage } from "@/modules/pets/pages/vaccinations-import-page";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/vaccinations/import")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.create"),
  component: VaccinationsImportRoute,
});

function VaccinationsImportRoute() {
  const { household } = Route.useRouteContext();
  const { petId } = Route.useParams();
  const navigate = Route.useNavigate();
  const to = "/h/$householdId/pets/$petId";
  const params = { householdId: household.id, petId };
  return <VaccinationsImportPage household={household} petId={petId} onSaved={() => void navigate({ to, params, search: { tab: "health", saved: true }, replace: true })} onCancel={() => void navigate({ to, params, search: { tab: "health" } })} />;
}
