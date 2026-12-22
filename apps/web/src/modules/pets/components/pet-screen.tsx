import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { usePet } from "@fogarr/module-pets/client/use-pets";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { PetsPage } from "./page";
import { Loaded } from "./shared";
import type { PetTab } from "./tabs";

/** Pantalla de algo de UNA mascota: la carga y vuelve a su ficha, en la pestaña de la que cuelga. */
export function PetScreen({ household, petId, tab, title, testId, children }: { household: HouseholdView; petId: string; tab?: PetTab; title: string; testId: string; children(pet: PetDetail): ReactNode }) {
  const t = useTranslations();
  const pet = usePet(household.id, petId);
  return (
    <PetsPage household={household} title={title} back={{ petId, name: pet.data?.name, ...(tab ? { tab } : {}) }} testId={testId}>
      <Loaded query={pet} notFound={t("pets.common.missing")}>
        {children}
      </Loaded>
    </PetsPage>
  );
}
