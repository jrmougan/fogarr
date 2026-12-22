import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { DocumentList } from "@/core/components";
import { can } from "@/core/household";
import { Card } from "@/ui";
import { actionLinkClass, useFormat, useHouseholdView, useVehiclesConfig } from "./shared";

/**
 * Pestaña «Papeles» de la ficha: los documentos del vehículo en el archivador del núcleo (RF-VEH-30) y
 * el camino a la inspección y el seguro, que son registros propios con sus ficheros.
 */
export function PapersTab({ householdId, vehicle }: { householdId: string; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const { date } = useFormat();
  const household = useHouseholdView(householdId);
  const { inspectionName } = useVehiclesConfig(householdId);
  if (!household) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  const params = { householdId, vehicleId: vehicle.id };
  const insurers = vehicle.currentPolicies.map((policy) => policy.insurerContact?.name ?? t("vehicles.insurance.noInsurer"));
  return (
    <div className="flex flex-col gap-4" data-testid="papers-tab">
      {vehicle.hasInspection ? (
        <Card title={inspectionName}>
          <p className="text-sm text-muted">{vehicle.isInspectionExempt ? t("vehicles.inspections.exempt") : vehicle.nextInspectionDate ? t("vehicles.inspections.next", { date: date(vehicle.nextInspectionDate) }) : t("vehicles.inspections.noNext")}</p>
          <Link to="/h/$householdId/vehicles/$vehicleId/inspections" params={params} className={actionLinkClass} data-testid="papers-inspections">
            {t("vehicles.papers.seeInspections")}
          </Link>
        </Card>
      ) : null}
      {vehicle.hasInsurance ? (
        <Card title={t("vehicles.insurance.title")}>
          <p className="text-sm text-muted">{insurers.length > 0 ? insurers.join(" · ") : t("vehicles.papers.noPolicy")}</p>
          <Link to="/h/$householdId/vehicles/$vehicleId/insurance" params={params} className={actionLinkClass} data-testid="papers-insurance">
            {t("vehicles.papers.seeInsurance")}
          </Link>
        </Card>
      ) : null}
      {can(household, "core.document.read") ? <DocumentList household={household} subject={{ moduleId: "vehicles", entityType: "vehicle", entityId: vehicle.id }} descriptors={[vehiclesDescriptor]} /> : null}
    </div>
  );
}
