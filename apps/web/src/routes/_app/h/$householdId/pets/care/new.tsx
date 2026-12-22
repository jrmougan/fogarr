import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { CareTaskNewPage } from "@/modules/pets/pages/care-pages";
import { parseNewForPetSearch } from "@/modules/pets/pages/daily-search";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/care/new")({
  validateSearch: parseNewForPetSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.care.manage"),
  component: CareTaskNewRoute,
});

function CareTaskNewRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <CareTaskNewPage household={household} search={search} onDone={() => void navigate({ to: "/h/$householdId/pets/care", params: { householdId: household.id }, replace: true })} />;
}
