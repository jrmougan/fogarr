import { useTranslations } from "use-intl";
import { useMedication } from "@fogarr/module-pets/client/use-medications";
import { usePets } from "@fogarr/module-pets/client/use-pets";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { MedicationForm } from "../components/medication-form";
import { PetsPage, ReadOnlyNote } from "../components/page";
import { Loaded, mayDo } from "../components/shared";
import type { NewForPetSearch } from "./daily-search";

/** Alta de una medicación (`/pets/medications/new`, RF-MAS-40). */
export function MedicationNewPage({ household, search, onSaved, onCancel }: { household: HouseholdView; search: NewForPetSearch; onSaved(medicationId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const pets = usePets(household.id);
  return (
    <PetsPage household={household} title={t("pets.medications.new")} back={search.pet ? { petId: search.pet, name: pets.data?.items.find((pet) => pet.id === search.pet)?.name, tab: "health" } : "home"} testId="medication-new-page">
      {mayDo(household, "pets.health.create") ? (
        <Loaded query={pets}>{({ items }) => <MedicationForm household={household} pets={items} petId={search.pet} visitId={search.visit} onSaved={onSaved} onCancel={onCancel} />}</Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </PetsPage>
  );
}

/** Edición de una medicación, también a mitad del tratamiento. */
export function MedicationEditPage({ household, medicationId, onDone }: { household: HouseholdView; medicationId: string; onDone(): void }) {
  const t = useTranslations();
  const medication = useMedication(household.id, medicationId);
  return (
    <PetsPage household={household} title={t("pets.medications.edit")} {...(medication.data ? { back: { petId: medication.data.petId, name: medication.data.petName, tab: "health" as const } } : { back: "home" as const })} testId="medication-edit-page">
      <Loaded query={medication} notFound={t("pets.common.recordMissing")}>
        {(data) =>
          data.canUpdate && mayDo(household, "pets.health.update") ? (
            <MedicationForm household={household} pets={[]} medication={data} onSaved={onDone} onCancel={onDone} />
          ) : (
            <Card>
              <ReadOnlyNote />
            </Card>
          )
        }
      </Loaded>
    </PetsPage>
  );
}
