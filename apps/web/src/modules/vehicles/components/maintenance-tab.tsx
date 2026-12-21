import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useServicePlans } from "@fogarr/module-vehicles/client/use-service-plans";
import { useServiceRecords } from "@fogarr/module-vehicles/client/use-service-records";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { Button } from "@/ui";
import { PlanRow } from "./plan-row";
import { ServiceRecordRow } from "./service-record-row";
import { actionLinkClass, EmptyState, Loaded, mayWrite, PagedList, useHouseholdView } from "./shared";

const RECENT = 5;

/** Pestaña «Mantenimiento» de la ficha: los planes en marcha, con «Hecho», y las últimas intervenciones. */
export function MaintenanceTab({ householdId, vehicle }: { householdId: string; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const household = useHouseholdView(householdId);
  const plans = useServicePlans(householdId, vehicle.id);
  const records = useServiceRecords(householdId, vehicle.id);
  if (!household) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  const params = { householdId, vehicleId: vehicle.id };
  const writable = mayWrite(household, vehicle, "vehicles.record.create");
  const recent = (records.data?.pages ?? []).flatMap((page) => page.items).slice(0, RECENT);
  return (
    <div className="flex flex-col gap-6" data-testid="maintenance-tab">
      <section className="flex flex-col gap-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t("vehicles.plans.title")}</h2>
          {writable ? (
            <Button asChild variant="secondary">
              <Link to="/h/$householdId/vehicles/$vehicleId/service-plans/new" params={params} data-testid="plan-new">
                {t("vehicles.plans.new")}
              </Link>
            </Button>
          ) : null}
        </header>
        <Loaded query={plans}>
          {({ items }) => {
            const active = items.filter((plan) => plan.isActive);
            return (
              <>
                {active.length === 0 ? <EmptyState text={t("vehicles.plans.empty")} testId="plans-empty" /> : null}
                <ul className="flex flex-col gap-2">
                  {active.map((plan) => (
                    <PlanRow key={plan.id} household={household} vehicle={vehicle} plan={plan} />
                  ))}
                </ul>
                {items.length > 0 ? (
                  <Link to="/h/$householdId/vehicles/$vehicleId/service-plans" params={params} className={actionLinkClass}>
                    {t("vehicles.plans.seeAll")}
                  </Link>
                ) : null}
              </>
            );
          }}
        </Loaded>
      </section>
      <section className="flex flex-col gap-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t("vehicles.records.recent")}</h2>
          {writable ? (
            <Button asChild variant="secondary">
              <Link to="/h/$householdId/vehicles/$vehicleId/service-records/new" params={params} data-testid="service-record-new">
                {t("vehicles.records.new")}
              </Link>
            </Button>
          ) : null}
        </header>
        <PagedList query={{ ...records, hasNextPage: false }} isEmpty={recent.length === 0} empty={<EmptyState text={t("vehicles.records.empty")} testId="service-records-empty" />}>
          <ul className="flex flex-col gap-2">
            {recent.map((record) => (
              <ServiceRecordRow key={record.id} householdId={householdId} record={record} />
            ))}
          </ul>
          {recent.length > 0 ? (
            <Link to="/h/$householdId/vehicles/$vehicleId/service-records" params={params} className={actionLinkClass} data-testid="service-records-all">
              {t("vehicles.records.seeAll")}
            </Link>
          ) : null}
        </PagedList>
      </section>
    </div>
  );
}
