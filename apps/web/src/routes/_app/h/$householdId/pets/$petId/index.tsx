import { createFileRoute, redirect } from "@tanstack/react-router";
import { PetDetailPage, RecordRedirectPage } from "@/modules/pets/pages/pet-detail-page";
import { parsePetSearch } from "@/modules/pets/pages/search";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/$petId/")({
  validateSearch: parsePetSearch,
  beforeLoad: ({ params, search }) => {
    // Los avisos y la agenda enlazan a la ficha con la pauta: tiene su propia pantalla.
    if (search.carePlan) throw redirect({ to: "/h/$householdId/pets/$petId/care-plans/$carePlanId", params: { ...params, carePlanId: search.carePlan }, replace: true });
  },
  component: PetRoute,
});

function PetRoute() {
  const { household } = Route.useRouteContext();
  const { petId } = Route.useParams();
  const { tab = "summary", record, saved, reason } = Route.useSearch();
  const navigate = Route.useNavigate();
  // En «Costes», el registro es un servicio: se destaca en la propia ficha.
  if (record && tab !== "costs") {
    const params = { householdId: household.id, petId };
    return (
      <RecordRedirectPage
        household={household}
        petId={petId}
        recordId={record}
        onFound={(kind) =>
          void (kind === "vaccinations"
            ? navigate({ to: "/h/$householdId/pets/$petId/vaccinations/$vaccinationId", params: { ...params, vaccinationId: record }, replace: true })
            : navigate({ to: "/h/$householdId/pets/$petId/dewormings/$dewormingId", params: { ...params, dewormingId: record }, replace: true }))
        }
      />
    );
  }
  return <PetDetailPage household={household} petId={petId} tab={tab} saved={saved === true} reason={reason} record={record} onTab={(next) => void navigate({ search: next === "summary" ? {} : { tab: next }, replace: true })} onRecord={(next) => void navigate({ search: { tab: "costs", ...(next ? { record: next } : {}) }, replace: true, resetScroll: false })} />;
}
