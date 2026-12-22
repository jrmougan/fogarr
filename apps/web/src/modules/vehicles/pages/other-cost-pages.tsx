import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useOtherCost, useOtherCosts, useRemoveOtherCost, useUpdateOtherCost } from "@fogarr/module-vehicles/client/use-other-costs";
import type { OtherCostDetail } from "@fogarr/module-vehicles/contract";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { CostBadge } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { LinkedFiles } from "../components/files";
import { OtherCostForm } from "../components/other-cost-form";
import { OtherCostRow } from "../components/other-cost-row";
import { costWithNotice, keepNotice, SavedWarnings, useSavedNotice, type Notice } from "../components/saved-notice";
import { DataRow, EmptyState, ErrorNote, Loaded, mayWrite, PagedList, useCurrency, useEnumLabel, useFormat } from "../components/shared";
import { VehicleScreen, Writable } from "../components/vehicle-screen";

/** Otros costes de un vehículo, el más reciente primero (RF-VEH-29). */
export function OtherCostsPage({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const costs = useOtherCosts(household.id, vehicleId);
  const items = (costs.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <VehicleScreen
      household={household}
      vehicleId={vehicleId}
      tab="papers"
      title={t("vehicles.otherCosts.title")}
      testId="other-costs-page"
      action={(vehicle) =>
        mayWrite(household, vehicle, "vehicles.record.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/vehicles/$vehicleId/other-costs/new" params={{ householdId: household.id, vehicleId }} data-testid="other-cost-new">
              {t("vehicles.otherCosts.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      {() => (
        <PagedList query={costs} isEmpty={items.length === 0} empty={<EmptyState text={t("vehicles.otherCosts.empty")} testId="other-costs-empty" />}>
          <ul className="flex flex-col gap-2">
            {items.map((record) => (
              <OtherCostRow key={record.id} householdId={household.id} record={record} />
            ))}
          </ul>
        </PagedList>
      )}
    </VehicleScreen>
  );
}

export function OtherCostNewPage({ household, vehicleId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; onSaved(otherCostId: string): void; onCancel(): void }) {
  const t = useTranslations();
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" title={t("vehicles.otherCosts.new")} testId="other-cost-new-page">
      {(vehicle) => (
        <Writable household={household} vehicle={vehicle} permission="vehicles.record.create">
          <OtherCostForm
            household={household}
            vehicle={vehicle}
            onSaved={(saved) => {
              keepNotice(saved);
              onSaved(saved.id);
            }}
            onCancel={onCancel}
          />
        </Writable>
      )}
    </VehicleScreen>
  );
}

function OtherCostView({ household, vehicle, record, notice, onEdit, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; record: OtherCostDetail; notice: Notice | undefined; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const currency = useCurrency(household.id);
  const { day, km, money } = useFormat();
  const update = useUpdateOtherCost();
  const remove = useRemoveOtherCost();
  const target = { householdId: household.id, vehicleId: vehicle.id, otherCostId: record.id };
  const writable = record.canUpdate && mayWrite(household, vehicle, "vehicles.record.update");
  const cost = costWithNotice(record.cost, notice);
  return (
    <>
      <h1 className="text-xl font-bold break-words">{record.description}</h1>
      <SavedWarnings notice={notice} />
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("vehicles.otherCosts.field.kind")}>{label("otherCostKind", record.kind)}</DataRow>
          <DataRow label={t("vehicles.otherCosts.field.costDate")}>{day(record.costDate)}</DataRow>
          <DataRow label={t("vehicles.common.amount")}>{currency ? money(record.amountCents, currency) : null}</DataRow>
          <DataRow label={t("vehicles.common.km")}>{record.odometerKm === null ? null : km(record.odometerKm)}</DataRow>
        </dl>
      </Card>
      {cost ? (
        <Card title={t("vehicles.records.cost")}>
          <CostBadge householdId={household.id} cost={cost} />
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("vehicles.otherCosts.receipts")}</h2>
        <LinkedFiles household={household} entity={{ refModule: "vehicles", refType: "otherCost", refId: record.id }} fileRole="receipt" label={t("vehicles.otherCosts.addReceipt")} writable={writable} onAdd={(receiptAttachmentIds) => update.mutateAsync({ ...target, receiptAttachmentIds })} />
        <ErrorNote error={update.error} />
      </section>
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Button variant="secondary" onClick={onEdit} data-testid="other-cost-edit">
            {t("vehicles.common.edit")}
          </Button>
        ) : null}
        {record.canDelete && mayWrite(household, vehicle, "vehicles.record.delete") ? (
          <RemoveRecord
            title={t("vehicles.otherCosts.removeTitle", { description: record.description })}
            description={t("vehicles.otherCosts.removeBody")}
            linked={record.cost?.status === "LINKED"}
            pending={remove.isPending}
            error={remove.error}
            onRemove={(options) => remove.mutate({ ...target, ...options }, { onSuccess: onRemoved })}
          />
        ) : null}
      </div>
    </>
  );
}

/** Ficha de otro coste: datos, gasto, justificantes y edición. */
export function OtherCostPage({ household, vehicleId, otherCostId, editing, onEditing, onRemoved }: { household: HouseholdView; vehicleId: string; otherCostId: string; editing: boolean; onEditing(editing: boolean): void; onRemoved(): void }) {
  const t = useTranslations();
  const record = useOtherCost(household.id, vehicleId, otherCostId);
  const [notice, showNotice] = useSavedNotice(otherCostId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" testId="other-cost-page" {...(editing ? { title: t("vehicles.otherCosts.edit") } : {})}>
      {(vehicle) => (
        <Loaded query={record} notFound={t("vehicles.otherCosts.missing")}>
          {(data) =>
            editing ? (
              <Writable household={household} vehicle={vehicle} permission="vehicles.record.update">
                <OtherCostForm
                  key={data.id}
                  household={household}
                  vehicle={vehicle}
                  record={data}
                  onCancel={() => onEditing(false)}
                  onSaved={(saved) => {
                    showNotice(saved);
                    onEditing(false);
                  }}
                />
              </Writable>
            ) : (
              <OtherCostView household={household} vehicle={vehicle} record={data} notice={notice} onEdit={() => onEditing(true)} onRemoved={onRemoved} />
            )
          }
        </Loaded>
      )}
    </VehicleScreen>
  );
}
