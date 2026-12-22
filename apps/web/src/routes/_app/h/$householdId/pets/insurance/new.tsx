import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { PolicyNewPage } from "@/modules/pets/pages/insurance-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/insurance/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.insurance.manage"),
  component: PolicyNewRoute,
});

function PolicyNewRoute() {
  const { household } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  const to = "/h/$householdId/pets/insurance";
  const params = { householdId: household.id };
  return <PolicyNewPage household={household} onSaved={(policy) => void navigate({ to, params, search: { policy }, replace: true })} onCancel={() => void navigate({ to, params, search: {}, replace: true })} />;
}
