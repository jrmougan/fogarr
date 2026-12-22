import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { preselectedVehicle, refuelVehicles } from "@fogarr/module-vehicles/client/use-refuel-form";
import { useRefuel, useRemoveRefuel, useUpdateRefuel } from "@fogarr/module-vehicles/client/use-refuels";
import { useVehiclesSettings } from "@fogarr/module-vehicles/client/use-settings";
import { useVehicle, useVehicles } from "@fogarr/module-vehicles/client/use-vehicles";
import type { RefuelDetail } from "@fogarr/module-vehicles/contract";
import type { Vehicle } from "@fogarr/module-vehicles/domain/types";
import { CostBadge } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { LinkedFiles } from "../components/files";
import { ReadOnlyNote, VehiclesPage } from "../components/page";
import { RefuelForm } from "../components/refuel-form";
import { actionLinkClass, DataRow, EmptyState, ErrorNote, Loaded, mayDo, mayWrite, useCurrency, useEnumLabel, useFormat, useVehiclesConfig } from "../components/shared";
import type { RefuelsSearch } from "./search";

/** Alta de un repostaje (flujo A). `vehicleId` es el de la URL; al elegir otro se cambia y se conserva lo tecleado. */
export function RefuelNewPage({ household, vehicleId, onVehicle, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; onVehicle(vehicleId: string): void; onSaved(vehicleId: string, search: RefuelsSearch): void; onCancel(): void }) {
  const t = useTranslations();
  const vehicles = useVehicles(household.id);
  const settings = useVehiclesSettings(household.id);
  return (
    <VehiclesPage household={household} title={t("vehicles.refuels.new")} back={{ vehicleId, name: vehicles.data?.items.find((item) => item.id === vehicleId)?.name }} testId="refuel-new-page">
      {!mayDo(household, "vehicles.log.create") ? (
        <Card>
          <ReadOnlyNote />
        </Card>
      ) : (
        <Loaded query={vehicles}>
          {({ items }) => {
            const offered = refuelVehicles(items);
            const vehicle = preselectedVehicle(offered, vehicleId);
            if (!vehicle) return <EmptyState text={t("vehicles.refuels.noVehicle")} />;
            return (
              <Loaded query={settings}>
                {(config) => (
                  <RefuelForm
                    household={household}
                    vehicle={vehicle}
                    vehicles={offered}
                    settings={config}
                    onVehicle={onVehicle}
                    onCreated={(saved) => onSaved(saved.vehicleId, { saved: saved.id, ...(saved.warnings.includes("ODOMETER_JUMP") ? { jump: true } : {}), ...(saved.expenseNotCreated ? { reason: saved.expenseNotCreated } : {}) })}
                    onCancel={onCancel}
                  />
                )}
              </Loaded>
            );
          }}
        </Loaded>
      )}
    </VehiclesPage>
  );
}

function RefuelView({ household, vehicle, refuel, onEdit, onRemoved }: { household: HouseholdView; vehicle: Vehicle; refuel: RefuelDetail; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, km, quantity, unitPrice, consumption, money } = useFormat();
  const currency = useCurrency(household.id);
  const { settings } = useVehiclesConfig(household.id);
  const update = useUpdateRefuel();
  const remove = useRemoveRefuel();
  const target = { householdId: household.id, vehicleId: vehicle.id, refuelId: refuel.id };
  const writable = household.status !== "ARCHIVED" && vehicle.archivedAt === null;
  return (
    <>
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("vehicles.common.date")}>{date(refuel.refuelDate)}</DataRow>
          <DataRow label={t("vehicles.refuels.energy")}>{label("energy", refuel.energyKind)}</DataRow>
          <DataRow label={t("vehicles.refuels.amountOf")}>{quantity(refuel.quantityMilli, refuel.energyKind)}</DataRow>
          <DataRow label={t("vehicles.refuels.total")}>{refuel.amountCents !== null && currency ? money(refuel.amountCents, currency) : null}</DataRow>
          <DataRow label={t("vehicles.refuels.price")}>{refuel.unitPriceMillis !== null && currency ? unitPrice(refuel.unitPriceMillis, refuel.energyKind, currency) : null}</DataRow>
          <DataRow label={t("vehicles.common.km")}>{refuel.odometerKm === null ? null : km(refuel.odometerKm)}</DataRow>
          <DataRow label={t("vehicles.consumption.title")}>{refuel.segment ? consumption(refuel.segment.consumptionMilliPer100Km, refuel.energyKind, settings.consumptionFormat) : t("vehicles.consumption.noSegment")}</DataRow>
          <DataRow label={t(refuel.energyKind === "ELECTRICITY" ? "vehicles.refuels.fullCharge" : "vehicles.refuels.fullTank")}>{t(refuel.isFullTank ? "common.yes" : "common.no")}</DataRow>
          <DataRow label={t("vehicles.refuels.missedPrevious")}>{refuel.missedPrevious ? t("common.yes") : null}</DataRow>
          <DataRow label={t("vehicles.refuels.chargeKind")}>{refuel.chargeKind ? label("charge", refuel.chargeKind) : null}</DataRow>
          <DataRow label={t("vehicles.refuels.station")}>{refuel.station}</DataRow>
          <DataRow label={t("vehicles.common.notes")}>{refuel.notes}</DataRow>
        </dl>
      </Card>
      {refuel.cost ? (
        <Card title={t("vehicles.refuels.cost")}>
          <CostBadge householdId={household.id} cost={refuel.cost} />
        </Card>
      ) : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("vehicles.refuels.receipt")}</h2>
        <LinkedFiles
          household={household}
          entity={{ refModule: "vehicles", refType: "refuel", refId: refuel.id }}
          fileRole="receipt"
          accept="image"
          label={t("vehicles.files.addReceipt")}
          writable={writable && refuel.canUpdate}
          onAdd={(receiptAttachmentIds) => update.mutateAsync({ ...target, receiptAttachmentIds })}
        />
        <ErrorNote error={update.error} />
      </section>
      <div className="flex flex-wrap gap-2">
        {writable && refuel.canUpdate ? (
          <Button variant="secondary" onClick={onEdit} data-testid="refuel-edit">
            {t("vehicles.common.edit")}
          </Button>
        ) : null}
        {writable && refuel.canDelete ? (
          <RemoveRecord title={t("vehicles.refuels.removeTitle")} description={t("vehicles.refuels.removeBody")} linked={refuel.cost?.status === "LINKED"} pending={remove.isPending} error={remove.error} onRemove={(options) => remove.mutate({ ...target, ...options }, { onSuccess: onRemoved })} />
        ) : null}
      </div>
    </>
  );
}

/** Un repostaje, con su ticket y su coste, y su edición. */
export function RefuelDetailPage({ household, vehicleId, refuelId, onRemoved }: { household: HouseholdView; vehicleId: string; refuelId: string; onRemoved(): void }) {
  const t = useTranslations();
  const vehicle = useVehicle(household.id, vehicleId);
  const refuel = useRefuel(household.id, vehicleId, refuelId);
  const settings = useVehiclesSettings(household.id);
  const [editing, setEditing] = useState(false);
  return (
    <VehiclesPage household={household} back={{ vehicleId, name: vehicle.data?.name }} title={t(refuel.data?.energyKind === "ELECTRICITY" ? "vehicles.refuel.charge" : "vehicles.refuel.refuel")} testId="refuel-page">
      <Link to="/h/$householdId/vehicles/$vehicleId/refuels" params={{ householdId: household.id, vehicleId }} className={actionLinkClass}>
        {t("vehicles.refuels.all")}
      </Link>
      <Loaded query={vehicle} notFound={t("vehicles.common.missing")}>
        {(owner) => (
          <Loaded query={refuel} notFound={t("vehicles.refuels.missing")}>
            {(data) =>
              editing && data.canUpdate && mayWrite(household, owner, "vehicles.log.manageOwn") ? (
                <Loaded query={settings}>{(config) => <RefuelForm household={household} vehicle={owner} settings={config} refuel={data} onUpdated={() => setEditing(false)} onCancel={() => setEditing(false)} />}</Loaded>
              ) : (
                <RefuelView household={household} vehicle={owner} refuel={data} onEdit={() => setEditing(true)} onRemoved={onRemoved} />
              )
            }
          </Loaded>
        )}
      </Loaded>
    </VehiclesPage>
  );
}
