import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { parseNewVisitSearch } from "@/modules/pets/pages/search";
import { VisitNewPage } from "@/modules/pets/pages/visit-pages";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/visits/new")({
  validateSearch: parseNewVisitSearch,
  beforeLoad: ({ context }) => requirePermission(context.household, "pets.health.create"),
  component: VisitNewRoute,
});

function VisitNewRoute() {
  const { household } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <VisitNewPage
      household={household}
      search={search}
      onSaved={(visit) =>
        void navigate({
          to: "/h/$householdId/pets/$petId",
          params: { householdId: household.id, petId: visit.petId },
          // Por qué el coste no llegó a Gastos solo lo dice esta respuesta.
          search: { tab: "health", saved: true, ...(visit.cost?.warning && visit.cost.status !== "LINKED" ? { reason: visit.cost.warning.reason } : {}) },
          replace: true,
        })
      }
      onCancel={(petId) =>
        void (petId
          ? navigate({ to: "/h/$householdId/pets/$petId", params: { householdId: household.id, petId }, search: { tab: "health" } })
          : navigate({ to: "/h/$householdId/pets", params: { householdId: household.id } }))
      }
    />
  );
}
