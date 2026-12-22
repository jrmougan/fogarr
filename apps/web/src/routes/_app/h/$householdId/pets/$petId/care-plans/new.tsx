import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { CarePlanNewPage } from "@/modules/pets/pages/care-plan-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/care-plans/new")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.create"),
  component: CarePlanNewRoute,
});

function CarePlanNewRoute() {
  const { household } = Route.useRouteContext();
  const { petId } = Route.useParams();
  const navigate = Route.useNavigate();
  const to = "/h/$householdId/pets/$petId";
  const params = { householdId: household.id, petId };
  return (
    <CarePlanNewPage
      household={household}
      petId={petId}
      onSaved={() => void navigate({ to, params, search: { tab: "health", saved: true }, replace: true })}
      onClose={() => void navigate({ to, params, search: { tab: "health" }, replace: true })}
    />
  );
}
