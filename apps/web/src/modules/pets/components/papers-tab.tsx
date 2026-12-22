import { useTranslations } from "use-intl";
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import { DocumentList } from "@/core/components";
import type { HouseholdView } from "@/core/household";

/** Pestaña «Papeles» (RF-MAS-82): los documentos de la mascota en el archivador del hogar. */
export function PapersTab({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  return (
    <div className="flex flex-col gap-3" data-testid="papers-tab">
      <p className="text-sm text-muted">{t("pets.detail.papersHint")}</p>
      <DocumentList household={household} subject={{ moduleId: "pets", entityType: "pet", entityId: pet.id }} descriptors={[petsDescriptor]} />
    </div>
  );
}
