import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useRemoveServicePlan, useServicePlans } from "@fogarr/module-vehicles/client/use-service-plans";
import type { ServicePlan, VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { PlanForm } from "../components/plan-form";
import { PlanRow } from "../components/plan-row";
import { EmptyState, Loaded, mayWrite } from "../components/shared";
import { VehicleScreen, Writable } from "../components/vehicle-screen";

/** Planes de un vehículo, del más urgente al menos (RF-VEH-13 y RF-VEH-14). `planId`, el que se resalta. */
export function ServicePlansPage({ household, vehicleId, planId }: { household: HouseholdView; vehicleId: string; planId?: string | undefined }) {
  const t = useTranslations();
  const plans = useServicePlans(household.id, vehicleId);
  return (
    <VehicleScreen
      household={household}
      vehicleId={vehicleId}
      title={t("vehicles.plans.title")}
      testId="service-plans-page"
      action={(vehicle) =>
        mayWrite(household, vehicle, "vehicles.record.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/vehicles/$vehicleId/service-plans/new" params={{ householdId: household.id, vehicleId }} data-testid="plan-new">
              {t("vehicles.plans.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      {(vehicle) => (
        <Loaded query={plans}>
          {({ items }) => {
            const active = items.filter((plan) => plan.isActive);
            const paused = items.filter((plan) => !plan.isActive);
            const list = (shown: readonly ServicePlan[], testId: string) => (
              <ul className="flex flex-col gap-2" data-testid={testId}>
                {shown.map((plan) => (
                  <PlanRow key={plan.id} household={household} vehicle={vehicle} plan={plan} highlighted={plan.id === planId} />
                ))}
              </ul>
            );
            return (
              <>
                {planId !== undefined && !items.some((plan) => plan.id === planId) ? (
                  <output className="block text-sm" data-testid="plan-missing">
                    {t("vehicles.plans.missing")}
                  </output>
                ) : null}
                {items.length === 0 ? <EmptyState text={t("vehicles.plans.empty")} testId="plans-empty" /> : null}
                {active.length > 0 ? list(active, "plans-active") : null}
                {paused.length > 0 ? (
                  <section className="flex flex-col gap-2">
                    <h2 className="text-base font-semibold">{t("vehicles.plans.paused")}</h2>
                    {list(paused, "plans-paused")}
                  </section>
                ) : null}
              </>
            );
          }}
        </Loaded>
      )}
    </VehicleScreen>
  );
}

export function ServicePlanNewPage({ household, vehicleId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; onSaved(planId: string): void; onCancel(): void }) {
  const t = useTranslations();
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} title={t("vehicles.plans.new")} testId="service-plan-new-page">
      {(vehicle) => (
        <Writable household={household} vehicle={vehicle} permission="vehicles.record.create">
          <PlanForm household={household} vehicle={vehicle} onSaved={onSaved} onCancel={onCancel} />
        </Writable>
      )}
    </VehicleScreen>
  );
}

function PlanEditor({ household, vehicle, plan, onSaved, onRemoved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; plan: ServicePlan; onSaved(planId: string): void; onRemoved(): void; onCancel(): void }) {
  const t = useTranslations();
  const remove = useRemoveServicePlan();
  return (
    <>
      <Writable household={household} vehicle={vehicle} permission="vehicles.record.update">
        <PlanForm household={household} vehicle={vehicle} plan={plan} onSaved={onSaved} onCancel={onCancel} />
      </Writable>
      {plan.canDelete && mayWrite(household, vehicle, "vehicles.record.delete") ? (
        <RemoveRecord
          title={t("vehicles.plans.removeTitle", { title: plan.title })}
          description={t("vehicles.plans.removeBody")}
          pending={remove.isPending}
          error={remove.error}
          onRemove={() => remove.mutate({ householdId: household.id, vehicleId: vehicle.id, servicePlanId: plan.id }, { onSuccess: onRemoved })}
        />
      ) : null}
    </>
  );
}

export function ServicePlanEditPage({ household, vehicleId, planId, onSaved, onRemoved, onCancel }: { household: HouseholdView; vehicleId: string; planId: string; onSaved(planId: string): void; onRemoved(): void; onCancel(): void }) {
  const t = useTranslations();
  const plans = useServicePlans(household.id, vehicleId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} title={t("vehicles.plans.edit")} testId="service-plan-edit-page">
      {(vehicle) => (
        <Loaded query={plans}>
          {({ items }) => {
            const plan = items.find((item) => item.id === planId);
            return plan ? (
              <PlanEditor key={plan.id} household={household} vehicle={vehicle} plan={plan} onSaved={onSaved} onRemoved={onRemoved} onCancel={onCancel} />
            ) : (
              <Card>
                <p className="text-sm" data-testid="vehicles-missing">
                  {t("vehicles.plans.missing")}
                </p>
              </Card>
            );
          }}
        </Loaded>
      )}
    </VehicleScreen>
  );
}
