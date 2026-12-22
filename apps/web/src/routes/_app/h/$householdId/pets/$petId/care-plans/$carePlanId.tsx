import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { CarePlanPage } from "@/modules/pets/pages/care-plan-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/care-plans/$carePlanId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.read"),
  component: CarePlanRoute,
});

function CarePlanRoute() {
  const { household } = Route.useRouteContext();
  const { petId, carePlanId } = Route.useParams();
  const navigate = Route.useNavigate();
  const to = "/h/$householdId/pets/$petId";
  const params = { householdId: household.id, petId };
  return (
    <CarePlanPage
      key={carePlanId}
      household={household}
      petId={petId}
      carePlanId={carePlanId}
      onSaved={() => void navigate({ to, params, search: { tab: "health", saved: true }, replace: true })}
      onClose={() => void navigate({ to, params, search: { tab: "health" }, replace: true })}
    />
  );
}
