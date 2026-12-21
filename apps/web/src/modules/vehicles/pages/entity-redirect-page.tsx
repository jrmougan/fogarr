import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useLocateVehicleEntity } from "@fogarr/module-vehicles/client/use-settings";
import type { HouseholdView } from "@/core/household";
import { VehiclesPage } from "../components/page";
import { Loaded } from "../components/shared";

/** `/go/{entityType}/{entityId}`: avisos y enlaces que no saben de qué vehículo es el registro (apartado 4.4). */
export function EntityRedirectPage({ household, entityType, entityId, onFound }: { household: HouseholdView; entityType: string; entityId: string; onFound(path: string): void }) {
  const t = useTranslations();
  const located = useLocateVehicleEntity(household.id, entityType, entityId);
  const path = located.data?.path;
  useEffect(() => {
    if (path) onFound(path);
    // `onFound` navega: solo cuenta que haya llegado la ruta.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  return (
    <VehiclesPage household={household} back="garage" testId="vehicles-redirect">
      <Loaded query={located} notFound={t("vehicles.common.recordMissing")}>
        {() => <p className="text-sm text-muted">{t("common.loading")}</p>}
      </Loaded>
    </VehiclesPage>
  );
}
