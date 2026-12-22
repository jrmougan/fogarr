import { createFileRoute } from "@tanstack/react-router";
import { IssuesPage } from "@/modules/vehicles/pages/issue-pages";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId/issues/")({
  component: IssueListRoute,
});

function IssueListRoute() {
  const { household } = Route.useRouteContext();
  const { vehicleId } = Route.useParams();
  return <IssuesPage household={household} vehicleId={vehicleId} />;
}
