import { createFileRoute } from "@tanstack/react-router";
import { WeightsPage } from "@/modules/pets/pages/weights-page";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/weights")({
  component: WeightsRoute,
});

function WeightsRoute() {
  const { household } = Route.useRouteContext();
  const { petId } = Route.useParams();
  return <WeightsPage household={household} petId={petId} />;
}
