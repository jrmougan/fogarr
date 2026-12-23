import { createFileRoute, useRouter } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { RecordPlanRedirectPage } from "@/modules/pets/pages/entity-redirect-page";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/care-plans/$carePlanId/record")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.create"),
  component: RecordPlanRoute,
});

function RecordPlanRoute() {
  const { household } = Route.useRouteContext();
  const { carePlanId } = Route.useParams();
  const router = useRouter();
  return <RecordPlanRedirectPage household={household} carePlanId={carePlanId} onFound={(path) => router.history.replace(`/h/${household.id}${path}`)} />;
}
