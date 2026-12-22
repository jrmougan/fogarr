import { createFileRoute, useRouter } from "@tanstack/react-router";
import { EntityRedirectPage } from "@/modules/pets/pages/entity-redirect-page";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/go/$entityType/$entityId")({
  component: EntityRedirectRoute,
});

function EntityRedirectRoute() {
  const { household } = Route.useRouteContext();
  const { entityType, entityId } = Route.useParams();
  const router = useRouter();
  return <EntityRedirectPage household={household} entityType={entityType} entityId={entityId} onFound={(path) => router.history.replace(`/h/${household.id}${path}`)} />;
}
