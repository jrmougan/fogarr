import { createFileRoute } from "@tanstack/react-router";
import { ServiceRecordsPage } from "@/modules/vehicles/pages/service-record-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/service-records/")({
  component: ServiceRecordListRoute,
});

function ServiceRecordListRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <ServiceRecordsPage household={household} vehicleId={vehicleId} />;
}
