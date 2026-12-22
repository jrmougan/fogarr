import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseNewForPetSearch } from "@/modules/pets/pages/daily-search";
import { MedicationNewPage } from "@/modules/pets/pages/medication-form-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/medications/new")({
  validateSearch: parseNewForPetSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.create"),
  component: MedicationNewRoute,
});

function MedicationNewRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const params = { householdId: household.id };
  return (
    <MedicationNewPage
      household={household}
      search={search}
      onSaved={(medicationId) => void navigate({ to: "/h/$householdId/pets/medications/$medicationId", params: { ...params, medicationId }, replace: true })}
      onCancel={() => void (search.pet ? navigate({ to: "/h/$householdId/pets/$petId", params: { ...params, petId: search.pet }, search: { tab: "health" } }) : navigate({ to: "/h/$householdId/pets", params }))}
    />
  );
}
