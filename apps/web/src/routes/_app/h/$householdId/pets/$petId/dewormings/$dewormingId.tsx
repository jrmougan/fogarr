import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { DewormingPage } from "@/modules/pets/pages/health-record-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/dewormings/$dewormingId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.read"),
  component: DewormingRoute,
});

function DewormingRoute() {
  const { household } = Route.useRouteContext();
  const { petId, dewormingId } = Route.useParams();
  const navigate = Route.useNavigate();
  const to = "/h/$householdId/pets/$petId";
  const params = { householdId: household.id, petId };
  return (
    <DewormingPage
      key={dewormingId}
      household={household}
      petId={petId}
      dewormingId={dewormingId}
      onSaved={() => void navigate({ to, params, search: { tab: "health", saved: true }, replace: true })}
      onClose={() => void navigate({ to, params, search: { tab: "health" }, replace: true })}
    />
  );
}
