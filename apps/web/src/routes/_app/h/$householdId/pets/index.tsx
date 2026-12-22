import { createFileRoute } from "@tanstack/react-router";
import { parseHomeSearch } from "@/modules/pets/pages/daily-search";
import { PetsHomePage } from "@/modules/pets/pages/pets-home-page";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/")({
  validateSearch: parseHomeSearch,
  component: PetsHomeRoute,
});

function PetsHomeRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <PetsHomePage household={household} search={search} onFormer={(shown) => void navigate({ search: shown ? { former: true } : {}, replace: true, resetScroll: false })} />;
}
