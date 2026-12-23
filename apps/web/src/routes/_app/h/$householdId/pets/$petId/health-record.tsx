import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { HealthRecordPrintPage } from "@/modules/pets/pages/printable-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/health-record")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.read"),
  component: HealthRecordPrintRoute,
});

function HealthRecordPrintRoute() {
  const { household } = Route.useRouteContext();
  const { petId } = Route.useParams();
  return <HealthRecordPrintPage household={household} petId={petId} />;
}
