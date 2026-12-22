import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useFines } from "@fogarr/module-vehicles/client/use-fines";
import { useTaxPayments } from "@fogarr/module-vehicles/client/use-taxes";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { actionLinkClass, ErrorNote, useFormat } from "./shared";
import { useTaxName } from "./tax-row";

function TaxCard({ household, vehicle }: { household: HouseholdView; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const { date } = useFormat();
  const taxName = useTaxName(household.id);
  const taxes = useTaxPayments(household.id, vehicle.id);
  const items = (taxes.data?.pages ?? []).flatMap((page) => page.items);
  // El año más reciente va primero: el pendiente más antiguo es el que corre prisa.
  const pending = items.findLast((tax) => tax.paidOn === null);
  const last = items[0];
  const text = vehicle.isTaxExempt
    ? t("vehicles.taxes.exempt")
    : pending
      ? pending.dueDate
        ? t("vehicles.taxes.summaryDue", { year: String(pending.year), date: date(pending.dueDate) })
        : t("vehicles.taxes.summaryPending", { year: String(pending.year) })
      : last
        ? t("vehicles.taxes.summaryPaid", { year: String(last.year) })
        : t("vehicles.taxes.none");
  return (
    <Card title={taxName}>
      {taxes.isError ? <ErrorNote error={taxes.error} /> : <p className="text-sm text-muted">{taxes.isPending ? t("common.loading") : text}</p>}
      <Link to="/h/$householdId/vehicles/$vehicleId/taxes" params={{ householdId: household.id, vehicleId: vehicle.id }} className={actionLinkClass} data-testid="obligations-taxes">
        {t("vehicles.taxes.see")}
      </Link>
    </Card>
  );
}

/** Impuesto (si el vehículo lo tiene), multas y otros costes: cómo están y el camino a cada lista. */
export function ObligationsSection({ household, vehicle }: { household: HouseholdView; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const fines = useFines(household.id, vehicle.id);
  const pendingFines = (fines.data?.pages ?? []).flatMap((page) => page.items).filter((fine) => fine.status === "PENDING").length;
  const params = { householdId: household.id, vehicleId: vehicle.id };
  return (
    <div className="flex flex-col gap-4" data-testid="obligations-section">
      {vehicle.hasTax ? <TaxCard household={household} vehicle={vehicle} /> : null}
      <Card title={t("vehicles.fines.title")}>
        {fines.isError ? <ErrorNote error={fines.error} /> : <p className="text-sm text-muted">{fines.isPending ? t("common.loading") : t("vehicles.fines.pendingCount", { count: pendingFines })}</p>}
        <Link to="/h/$householdId/vehicles/$vehicleId/fines" params={params} className={actionLinkClass} data-testid="obligations-fines">
          {t("vehicles.fines.see")}
        </Link>
      </Card>
      <Card title={t("vehicles.otherCosts.title")}>
        <p className="text-sm text-muted">{t("vehicles.otherCosts.summary")}</p>
        <Link to="/h/$householdId/vehicles/$vehicleId/other-costs" params={params} className={actionLinkClass} data-testid="obligations-other-costs">
          {t("vehicles.otherCosts.see")}
        </Link>
      </Card>
    </div>
  );
}
