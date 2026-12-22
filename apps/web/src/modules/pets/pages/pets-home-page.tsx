import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { usePets } from "@fogarr/module-pets/client/use-pets";
import { useUpcomingCare } from "@fogarr/module-pets/client/use-upcoming";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { CareLogButton } from "../components/care-log-form";
import { CostSummaryCard } from "../components/cost-summary-card";
import { DueRow } from "../components/due";
import { PetsPage } from "../components/page";
import { PetCard } from "../components/pet-card";
import { actionLinkClass, EmptyState, Loaded, mayDo } from "../components/shared";
import { TodayPanel } from "../components/today-list";
import type { HomeSearch } from "./daily-search";

function AddPetLink({ household, first = false }: { household: HouseholdView; first?: boolean }) {
  const t = useTranslations();
  return (
    <Button asChild variant={first ? "primary" : "secondary"} className="self-start">
      <Link to="/h/$householdId/pets/new" params={{ householdId: household.id }} data-testid="pet-add">
        <Icon name="Plus" />
        {t(first ? "pets.list.addFirst" : "pets.list.add")}
      </Link>
    </Button>
  );
}

function UpcomingCard({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const upcoming = useUpcomingCare(household.id);
  return (
    <Card title={t("pets.due.title")}>
      <Loaded query={upcoming}>
        {({ items }) =>
          items.length === 0 ? (
            <p className="text-sm text-muted">{t("pets.due.empty")}</p>
          ) : (
            <ul className="flex flex-col gap-3" data-testid="pets-upcoming">
              {items.map((due) => (
                <DueRow key={due.id} household={household} due={due} showPet />
              ))}
            </ul>
          )
        }
      </Loaded>
    </Card>
  );
}

/** Las que ya no están (RF-MAS-07): su historial se conserva. */
function FormerPets({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const former = usePets(household.id, { scope: "FORMER" });
  return (
    <Loaded query={former}>
      {({ items }) =>
        items.length === 0 ? (
          <EmptyState text={t("pets.list.noFormer")} testId="former-empty" />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="former-pets">
            {items.map((pet) => (
              <PetCard key={pet.id} household={household} pet={pet} />
            ))}
          </ul>
        )
      }
    </Loaded>
  );
}

/** Inicio de Mascotas (apartado 6): primero lo de hoy, después las mascotas y lo que se acerca. */
export function PetsHomePage({ household, search, onFormer }: { household: HouseholdView; search: HomeSearch; onFormer(shown: boolean): void }) {
  const t = useTranslations();
  const pets = usePets(household.id);
  const params = { householdId: household.id };
  const create = mayDo(household, "pets.pet.create");
  const hasPets = (pets.data?.items.length ?? 0) > 0;
  return (
    <PetsPage household={household} title={t("pets.nav.home")} testId="module-pets" action={create && hasPets ? <AddPetLink household={household} /> : null}>
      <Loaded query={pets}>
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState text={t("pets.list.empty")} testId="pets-empty">
              {create ? <AddPetLink household={household} first /> : null}
            </EmptyState>
          ) : (
            <>
              {can(household, "pets.care.read") ? (
                <Card title={t("pets.today.title")}>
                  <TodayPanel household={household} careTaskId={search.careTask} />
                  {search.careTask ? (
                    <Link to="/h/$householdId/pets/care/$careTaskId" params={{ ...params, careTaskId: search.careTask }} className={actionLinkClass}>
                      {t("pets.today.openRoutine")}
                    </Link>
                  ) : null}
                  {mayDo(household, "pets.care.log") ? <CareLogButton household={household} pets={items} /> : null}
                  <Link to="/h/$householdId/pets/care" params={params} className={actionLinkClass} data-testid="open-care">
                    {t("pets.care.openAll")}
                  </Link>
                </Card>
              ) : null}
              <section className="flex flex-col gap-3">
                <h2 className="text-base font-semibold">{t("pets.list.title")}</h2>
                <ul className="grid gap-3 sm:grid-cols-2">
                  {items.map((pet) => (
                    <PetCard key={pet.id} household={household} pet={pet} />
                  ))}
                </ul>
              </section>
              <UpcomingCard household={household} />
              {can(household, "pets.cost.read") ? <CostSummaryCard household={household} /> : null}
            </>
          )
        }
      </Loaded>
      <section className="flex flex-col gap-3">
        <Button variant="ghost" className="self-start" aria-expanded={search.former === true} onClick={() => onFormer(!search.former)} data-testid="former-toggle">
          {t(search.former ? "pets.list.hideFormer" : "pets.list.showFormer")}
        </Button>
        {search.former ? <FormerPets household={household} /> : null}
      </section>
    </PetsPage>
  );
}
