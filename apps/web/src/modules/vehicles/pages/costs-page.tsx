import { useTranslations } from "use-intl";
import type { HouseholdView } from "@/core/household";
import type { CostPeriod } from "../components/cost-period";
import { CostsPanel } from "../components/costs-panel";
import { VehicleScreen } from "../components/vehicle-screen";

/** Costes de un vehículo en su propia pantalla (`/costs`), con el periodo en la URL (RF-VEH-41). */
export function VehicleCostsPage({ household, vehicleId, period, onPeriod }: { household: HouseholdView; vehicleId: string; period: CostPeriod; onPeriod(period: CostPeriod): void }) {
  const t = useTranslations();
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="costs" title={t("vehicles.costs.title")} testId="costs-page">
      {(vehicle) => <CostsPanel household={household} vehicle={vehicle} period={period} onPeriod={onPeriod} />}
    </VehicleScreen>
  );
}
