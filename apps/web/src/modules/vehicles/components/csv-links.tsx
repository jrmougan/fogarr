import { useTranslations } from "use-intl";
import { vehicleCsvPath } from "@fogarr/module-vehicles/client/export-path";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { apiUrl } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";

/** Descarga en CSV de repostajes y costes (RF-VEH-43): enlaces del mismo origen, como la exportación de Gastos. */
export function CsvLinks({ household, vehicle }: { household: HouseholdView; vehicle: VehicleDetail }) {
  const t = useTranslations();
  // También en un hogar o un vehículo archivados: solo lee.
  if (!can(household, "vehicles.data.export")) return null;
  return (
    <Card title={t("vehicles.costs.export.title")}>
      <p className="text-sm text-muted">{t("vehicles.costs.export.hint")}</p>
      <div className="flex flex-wrap gap-2">
        {(["costs", "refuels"] as const).map((kind) => (
          <Button key={kind} asChild variant="secondary">
            <a href={apiUrl(vehicleCsvPath(household.id, vehicle.id, kind))} download data-testid={`csv-${kind}`}>
              {t(`vehicles.costs.export.${kind}`)}
            </a>
          </Button>
        ))}
      </div>
    </Card>
  );
}
