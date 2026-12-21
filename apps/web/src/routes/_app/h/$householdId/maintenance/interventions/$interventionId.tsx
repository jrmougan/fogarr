import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseEditSearch } from "@/modules/maintenance/pages/search";
import { InterventionPage } from "@/modules/maintenance/pages/intervention-pages";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/interventions/$interventionId")({
  validateSearch: parseEditSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.intervention.read"),
  component: InterventionRoute,
});

function InterventionRoute() {
  const { household } = Route.useRouteContext();
  const { interventionId } = Route.useParams();
  const { edit = false } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <InterventionPage
      household={household}
      interventionId={interventionId}
      editing={edit}
      onEditing={(editing) => void navigate({ search: editing ? { edit: true } : {}, replace: true })}
      onRemoved={() => void navigate({ to: "/h/$householdId/maintenance/history", params: { householdId: household.id } })}
    />
  );
}
