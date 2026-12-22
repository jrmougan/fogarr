import { createFileRoute, useRouter } from "@tanstack/react-router";
import { EntityRedirectPage } from "@/modules/pets/pages/entity-redirect-page";

// Ruta de entrada a un servicio: el servidor dice si se ve en la ficha de su mascota o en su póliza.
export const Route = createFileRoute("/_app/h/$householdId/pets/service-records/$serviceRecordId")({
  component: ServiceRecordRedirectRoute,
});

function ServiceRecordRedirectRoute() {
  const { household } = Route.useRouteContext();
  const { serviceRecordId } = Route.useParams();
  const router = useRouter();
  return <EntityRedirectPage household={household} entityType="serviceRecord" entityId={serviceRecordId} onFound={(path) => router.history.replace(`/h/${household.id}${path}`)} />;
}
