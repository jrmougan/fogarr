import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useDeworming } from "@fogarr/module-pets/client/use-dewormings";
import { usePet } from "@fogarr/module-pets/client/use-pets";
import { useVaccination } from "@fogarr/module-pets/client/use-vaccinations";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { CareTab } from "../components/care-tab";
import { CostsTab } from "../components/costs-tab";
import { HealthTab } from "../components/health-tab";
import { PetsPage } from "../components/page";
import { PapersTab } from "../components/papers-tab";
import { PetHeader } from "../components/pet-header";
import { SavedNotice } from "../components/saved-notice";
import { isCurrentPet, Loaded, mayDo } from "../components/shared";
import { SummaryTab } from "../components/summary-tab";
import { PET_TABS, type PetTab } from "../components/tabs";

export { SavedNotice } from "../components/saved-notice";

/** Lo que hace falta para ver cada pestaña; sin ello no se ofrece. */
const TAB_PERMISSION: Partial<Record<PetTab, string>> = { health: "pets.health.read", care: "pets.care.read", papers: "core.document.read", costs: "pets.cost.read" };

const showTab = (button: HTMLButtonElement | null) => button?.scrollIntoView?.({ block: "nearest", inline: "nearest" });

interface TabProps {
  tab: PetTab;
  onTab(tab: PetTab): void;
  /** Servicio abierto en «Costes» (`?record=`). */
  record?: string | undefined;
  onRecord?(recordId: string | undefined): void;
}

function Detail({ household, pet, tab, onTab, record, onRecord = () => undefined }: TabProps & { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const tabs = PET_TABS.filter((value) => TAB_PERMISSION[value] === undefined || can(household, TAB_PERMISSION[value]));
  const current = tabs.includes(tab) ? tab : "summary";
  return (
    <>
      <PetHeader household={household} pet={pet} />
      {isCurrentPet(pet) ? null : (
        <p className="text-sm text-muted" data-testid="pet-former">
          {t("pets.detail.formerNote")}
        </p>
      )}
      {mayDo(household, "pets.pet.update") ? (
        <Button asChild variant="secondary" className="self-start">
          <Link to="/h/$householdId/pets/$petId/edit" params={{ householdId: household.id, petId: pet.id }} data-testid="pet-edit">
            <Icon name="Pencil" />
            {t("pets.detail.edit")}
          </Link>
        </Button>
      ) : null}
      <fieldset className="flex min-w-0 gap-1 overflow-x-auto">
        <legend className="sr-only">{t("pets.detail.tabs")}</legend>
        {tabs.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={current === value}
            // En un móvil no caben todas: la elegida por un enlace tiene que quedar a la vista.
            ref={current === value ? showTab : null}
            onClick={() => onTab(value)}
            className="min-h-11 shrink-0 rounded-card px-3 text-sm text-muted hover:bg-surface focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-primary"
            data-testid={`pet-tab-${value}`}
          >
            {t(`pets.tabs.${value}`)}
          </button>
        ))}
      </fieldset>
      {current === "summary" ? <SummaryTab household={household} pet={pet} /> : null}
      {current === "health" ? <HealthTab household={household} pet={pet} /> : null}
      {current === "care" ? <CareTab household={household} pet={pet} /> : null}
      {current === "papers" ? <PapersTab household={household} pet={pet} /> : null}
      {current === "costs" ? <CostsTab household={household} pet={pet} record={record} onRecord={onRecord} /> : null}
    </>
  );
}

/** Ficha de una mascota: Resumen, Salud, Cuidados, Papeles y Costes. */
export function PetDetailPage({ household, petId, saved = false, reason, ...tabs }: TabProps & { household: HouseholdView; petId: string; saved?: boolean; reason?: string | undefined }) {
  const t = useTranslations();
  const pet = usePet(household.id, petId);
  return (
    <PetsPage household={household} back="home" testId="pet-page">
      {saved ? <SavedNotice reason={reason} /> : null}
      <Loaded query={pet} notFound={t("pets.common.missing")}>
        {(data) => <Detail key={data.id} household={household} pet={data} {...tabs} />}
      </Loaded>
    </PetsPage>
  );
}

/**
 * `?record=<id>`: los enlaces del servidor a una vacuna o a una desparasitación no dicen cuál de las dos
 * es. Se prueban las dos y se abre la que exista.
 */
export function RecordRedirectPage({ household, petId, recordId, onFound }: { household: HouseholdView; petId: string; recordId: string; onFound(kind: "vaccinations" | "dewormings"): void }) {
  const t = useTranslations();
  const vaccination = useVaccination(household.id, recordId);
  const deworming = useDeworming(household.id, recordId);
  const found = vaccination.data ? "vaccinations" : deworming.data ? "dewormings" : null;
  useEffect(() => {
    if (found) onFound(found);
    // `onFound` navega: solo cuenta que se sepa cuál es.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [found]);
  return (
    <PetsPage household={household} back={{ petId, tab: "health" }} testId="pets-record-redirect">
      {vaccination.isError && deworming.isError ? (
        <Loaded query={vaccination} notFound={t("pets.common.recordMissing")}>
          {() => null}
        </Loaded>
      ) : (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      )}
    </PetsPage>
  );
}
