import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { VisitPage } from "@/modules/pets/pages/visit-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/visits/$visitId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.read"),
  component: VisitRoute,
});

function VisitRoute() {
  const { household } = Route.useRouteContext();
  const { visitId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <VisitPage
      key={visitId}
      household={household}
      visitId={visitId}
      onSaved={(visit) =>
        void navigate({
          to: "/h/$householdId/pets/$petId",
          params: { householdId: household.id, petId: visit.petId },
          // Por qué el coste no llegó a Gastos solo lo dice esta respuesta.
          search: { tab: "health", saved: true, ...(visit.cost?.warning && visit.cost.status !== "LINKED" ? { reason: visit.cost.warning.reason } : {}) },
          replace: true,
        })
      }
      onClose={(petId) => void navigate({ to: "/h/$householdId/pets/$petId", params: { householdId: household.id, petId }, search: { tab: "health" }, replace: true })}
    />
  );
}
