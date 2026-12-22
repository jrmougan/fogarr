import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useVehicle } from "@fogarr/module-vehicles/client/use-vehicles";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { VehiclesPage, ReadOnlyNote } from "./page";
import { Loaded, mayWrite } from "./shared";
import type { VehicleTab } from "./tabs";

/** Pantalla de algo de un vehículo: lo lee, vuelve a su ficha y dice si ya no existe. */
export function VehicleScreen({
  household,
  vehicleId,
  tab = "maintenance",
  title,
  action,
  testId,
  children,
}: {
  household: HouseholdView;
  vehicleId: string;
  /** Pestaña de la ficha a la que se vuelve. */
  tab?: VehicleTab;
  title?: string;
  action?(vehicle: VehicleDetail): ReactNode;
  testId: string;
  children(vehicle: VehicleDetail): ReactNode;
}) {
  const t = useTranslations();
  const vehicle = useVehicle(household.id, vehicleId);
  return (
    <VehiclesPage household={household} back={{ vehicleId, name: vehicle.data?.name, tab }} testId={testId} {...(title ? { title } : {})} {...(vehicle.data && action ? { action: action(vehicle.data) } : {})}>
      <Loaded query={vehicle} notFound={t("vehicles.common.missing")}>
        {children}
      </Loaded>
    </VehiclesPage>
  );
}

/** Un formulario, solo para quien puede guardarlo; si no, por qué no. */
export function Writable({ household, vehicle, permission, children }: { household: HouseholdView; vehicle: { archivedAt: string | null }; permission: string; children: ReactNode }) {
  if (mayWrite(household, vehicle, permission)) return children;
  return (
    <Card>
      <ReadOnlyNote />
    </Card>
  );
}
