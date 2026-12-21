import { useState } from "react";
import { useTranslations } from "use-intl";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import type { CostPeriod } from "./cost-period";
import { CostsPanel } from "./costs-panel";
import { useHouseholdView } from "./shared";

/** Pestaña «Costes» de la ficha (RF-VEH-41). */
export function CostsTab({ householdId, vehicle }: { householdId: string; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const household = useHouseholdView(householdId);
  const [period, setPeriod] = useState<CostPeriod>("year");
  if (!household) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  return <CostsPanel household={household} vehicleId={vehicle.id} period={period} onPeriod={setPeriod} />;
}
