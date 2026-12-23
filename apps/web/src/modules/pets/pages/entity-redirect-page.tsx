import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useCarePlan } from "@fogarr/module-pets/client/use-care-plans";
import { useLocatePetEntity } from "@fogarr/module-pets/client/use-pets";
import type { HouseholdView } from "@/core/household";
import { recordPlanPath } from "../components/care-plans-section";
import { PetsPage } from "../components/page";
import { Loaded } from "../components/shared";

/** `/pets/go/{entityType}/{entityId}`: avisos y enlaces que solo conocen la referencia del registro. */
export function EntityRedirectPage({ household, entityType, entityId, onFound }: { household: HouseholdView; entityType: string; entityId: string; onFound(path: string): void }) {
  const t = useTranslations();
  const located = useLocatePetEntity(household.id, entityType, entityId);
  const path = located.data?.path;
  useEffect(() => {
    if (path) onFound(path);
    // `onFound` navega: solo cuenta que haya llegado la ruta.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  return (
    <PetsPage household={household} back="home" testId="pets-redirect">
      <Loaded query={located} notFound={t("pets.common.recordMissing")}>
        {() => <p className="text-sm text-muted">{t("common.loading")}</p>}
      </Loaded>
    </PetsPage>
  );
}

/** `/pets/care-plans/{carePlanId}/record`: el formulario del registro que cumple una pauta, según su tipo (RF-MAS-31). */
export function RecordPlanRedirectPage({ household, carePlanId, onFound }: { household: HouseholdView; carePlanId: string; onFound(path: string): void }) {
  const t = useTranslations();
  const plan = useCarePlan(household.id, carePlanId);
  const path = plan.data ? recordPlanPath(plan.data) : undefined;
  useEffect(() => {
    if (path) onFound(path);
    // `onFound` navega: solo cuenta que haya llegado la ruta.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  return (
    <PetsPage household={household} back="home" testId="pets-record-plan">
      <Loaded query={plan} notFound={t("pets.common.recordMissing")}>
        {() => <p className="text-sm text-muted">{t("common.loading")}</p>}
      </Loaded>
    </PetsPage>
  );
}
