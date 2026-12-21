import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parsePresetSearch } from "@/modules/maintenance/pages/search";
import { InterventionNewPage } from "@/modules/maintenance/pages/intervention-pages";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/interventions/new")({
  validateSearch: parsePresetSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "maintenance.intervention.create"),
  component: InterventionNewRoute,
});

function InterventionNewRoute() {
  const { household } = Route.useRouteContext();
  const preset = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <InterventionNewPage
      household={household}
      preset={preset}
      onSaved={(interventionId) => void navigate({ to: "/h/$householdId/maintenance/interventions/$interventionId", params: { householdId: household.id, interventionId } })}
      onCancel={() => void (preset.issueId ? navigate({ to: "/h/$householdId/maintenance/issues/$issueId", params: { householdId: household.id, issueId: preset.issueId } }) : navigate({ to: "/h/$householdId/maintenance/history", params: { householdId: household.id } }))}
    />
  );
}
