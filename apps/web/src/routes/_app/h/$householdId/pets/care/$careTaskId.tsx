import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { CareTaskPage } from "@/modules/pets/pages/care-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/care/$careTaskId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.care.read"),
  component: CareTaskRoute,
});

function CareTaskRoute() {
  const { household } = Route.useRouteContext();
  const { careTaskId } = Route.useParams();
  const navigate = Route.useNavigate();
  return <CareTaskPage key={careTaskId} household={household} careTaskId={careTaskId} onDone={() => void navigate({ to: "/h/$householdId/pets/care", params: { householdId: household.id } })} />;
}
