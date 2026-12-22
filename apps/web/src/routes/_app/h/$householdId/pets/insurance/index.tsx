import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { InsurancePage } from "@/modules/pets/pages/insurance-pages";
import { parseInsuranceSearch } from "@/modules/pets/pages/search";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/insurance/")({
  validateSearch: parseInsuranceSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.insurance.read"),
  component: InsuranceRoute,
});

function InsuranceRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <InsurancePage
      household={household}
      search={search}
      onRecord={(record) => void navigate({ search: { ...(search.policy ? { policy: search.policy } : {}), ...(record ? { record } : {}) }, replace: true, resetScroll: false })}
      onRemoved={() => void navigate({ search: {}, replace: true })}
    />
  );
}
