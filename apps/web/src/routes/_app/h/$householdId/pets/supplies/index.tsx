import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { SuppliesPage } from "@/modules/pets/pages/supplies-page";
import { parseSuppliesSearch } from "@/modules/pets/pages/supplies-search";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/supplies/")({
  validateSearch: parseSuppliesSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.supply.read"),
  component: SuppliesRoute,
});

function SuppliesRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <SuppliesPage household={household} search={search} onSearch={(next) => void navigate({ search: next, replace: !next.add })} />;
}
