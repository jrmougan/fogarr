import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useIssue } from "@fogarr/module-vehicles/client/use-issues";
import { useServicePlans } from "@fogarr/module-vehicles/client/use-service-plans";
import { useRemoveServiceRecord, useServiceRecord, useServiceRecords, useUpdateServiceRecord } from "@fogarr/module-vehicles/client/use-service-records";
import type { ServiceRecordDetail } from "@fogarr/module-vehicles/contract";
import type { Issue, ServicePlan, VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { ActivityTimeline, CostBadge } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { LinkedFiles } from "../components/files";
import { costWithNotice, keepNotice, SavedWarnings, useSavedNotice, type Notice } from "../components/saved-notice";
import { ServiceRecordForm } from "../components/service-record-form";
import { ServiceRecordRow } from "../components/service-record-row";
import { ContactLine, DataRow, EmptyState, ErrorNote, linkClass, Loaded, mayWrite, PagedList, useEnumLabel, useFormat } from "../components/shared";
import { VehicleScreen, Writable } from "../components/vehicle-screen";

/** Intervenciones de un vehículo, la más reciente primero (RF-VEH-16 a). */
export function ServiceRecordsPage({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const records = useServiceRecords(household.id, vehicleId);
  const items = (records.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <VehicleScreen
      household={household}
      vehicleId={vehicleId}
      title={t("vehicles.records.title")}
      testId="service-records-page"
      action={(vehicle) =>
        mayWrite(household, vehicle, "vehicles.record.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/vehicles/$vehicleId/service-records/new" params={{ householdId: household.id, vehicleId }} data-testid="service-record-new">
              {t("vehicles.records.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      {() => (
        <PagedList query={records} isEmpty={items.length === 0} empty={<EmptyState text={t("vehicles.records.empty")} testId="service-records-empty" />}>
          <ul className="flex flex-col gap-2">
            {items.map((record) => (
              <ServiceRecordRow key={record.id} householdId={household.id} record={record} />
            ))}
          </ul>
        </PagedList>
      )}
    </VehicleScreen>
  );
}

/** Alta; con `planId`, la de «Hecho» de ese plan (flujo C); con `issueId`, la reparación de esa avería (flujo E). */
export function ServiceRecordNewPage({ household, vehicleId, planId, issueId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; planId?: string | undefined; issueId?: string | undefined; onSaved(serviceRecordId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const plans = useServicePlans(household.id, vehicleId);
  const issue = useIssue(household.id, vehicleId, issueId ?? "", { enabled: issueId !== undefined });
  const form = (vehicle: VehicleDetail, items: readonly ServicePlan[], repaired?: Issue) => (
    <ServiceRecordForm
      household={household}
      vehicle={vehicle}
      plans={items}
      planId={planId}
      issue={repaired}
      onSaved={(saved) => {
        keepNotice(saved);
        onSaved(saved.id);
      }}
      onCancel={onCancel}
    />
  );
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} title={t(issueId === undefined ? "vehicles.records.new" : "vehicles.issues.repair")} testId="service-record-new-page">
      {(vehicle) => (
        <Writable household={household} vehicle={vehicle} permission="vehicles.record.create">
          <Loaded query={plans}>
            {({ items }) =>
              issueId === undefined ? (
                form(vehicle, items)
              ) : (
                <Loaded query={issue} notFound={t("vehicles.issues.missing")}>
                  {(repaired) => form(vehicle, items, repaired)}
                </Loaded>
              )
            }
          </Loaded>
        </Writable>
      )}
    </VehicleScreen>
  );
}

function useWarrantyText(): (record: ServiceRecordDetail) => string | null {
  const t = useTranslations();
  const { date, km } = useFormat();
  return ({ warrantyUntilDate, warrantyUntilKm }) => {
    if (warrantyUntilDate && warrantyUntilKm !== null) return t("vehicles.records.warrantyBoth", { date: date(warrantyUntilDate), km: km(warrantyUntilKm) });
    if (warrantyUntilDate) return t("vehicles.records.warrantyDate", { date: date(warrantyUntilDate) });
    return warrantyUntilKm === null ? null : t("vehicles.records.warrantyKm", { km: km(warrantyUntilKm) });
  };
}

function ServiceRecordView({ household, vehicle, record, notice, onEdit, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; record: ServiceRecordDetail; notice: Notice | undefined; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { day, km } = useFormat();
  const warranty = useWarrantyText();
  const update = useUpdateServiceRecord();
  const remove = useRemoveServiceRecord();
  const target = { householdId: household.id, vehicleId: vehicle.id, serviceRecordId: record.id };
  const entity = { refModule: "vehicles", refType: "serviceRecord", refId: record.id } as const;
  const writable = record.canUpdate && mayWrite(household, vehicle, "vehicles.record.update");
  const cost = costWithNotice(record.cost, notice);
  return (
    <>
      <h1 className="text-xl font-bold break-words">{record.title}</h1>
      <SavedWarnings notice={notice} />
      {record.needsReview ? (
        <Card>
          <p className="text-sm font-semibold" data-testid="needs-review">
            {t("vehicles.records.needsReview")}
          </p>
          <p className="text-sm text-muted">{t("vehicles.records.needsReviewHint")}</p>
          {writable ? (
            <Button className="self-start" onClick={onEdit} data-testid="service-record-complete">
              {t("vehicles.records.complete")}
            </Button>
          ) : null}
        </Card>
      ) : null}
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("vehicles.records.field.date")}>{day(record.serviceDate)}</DataRow>
          <DataRow label={t("vehicles.records.field.kind")}>{label("serviceKind", record.kind)}</DataRow>
          <DataRow label={t("vehicles.common.km")}>{record.odometerKm === null ? null : km(record.odometerKm)}</DataRow>
          <DataRow label={t("vehicles.records.field.workshop")}>{record.isSelfService ? t("vehicles.records.selfService") : record.workshopContact ? <ContactLine household={household} contact={record.workshopContact} /> : null}</DataRow>
          <DataRow label={t("vehicles.issues.repairOf")}>
            {record.issue ? (
              <Link to="/h/$householdId/vehicles/$vehicleId/issues/$issueId" params={{ householdId: household.id, vehicleId: vehicle.id, issueId: record.issue.id }} className={linkClass} data-testid="service-record-issue-link">
                {record.issue.title}
              </Link>
            ) : null}
          </DataRow>
          <DataRow label={t("vehicles.records.field.plans")}>
            {record.plans.length > 0 ? (
              <span className="flex flex-wrap gap-x-3" data-testid="service-record-fulfilled">
                {record.plans.map((plan) => (
                  <Link key={plan.id} to="/h/$householdId/vehicles/$vehicleId/service-plans" params={{ householdId: household.id, vehicleId: vehicle.id }} search={{ plan: plan.id }} className={linkClass}>
                    {plan.title}
                  </Link>
                ))}
              </span>
            ) : null}
          </DataRow>
          <DataRow label={t("vehicles.records.warranty")}>{warranty(record)}</DataRow>
          <DataRow label={t("vehicles.records.field.description")}>{record.description}</DataRow>
        </dl>
      </Card>
      {cost ? (
        <Card title={t("vehicles.records.cost")}>
          <CostBadge householdId={household.id} cost={cost} />
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("vehicles.records.files")}</h2>
        <LinkedFiles household={household} entity={entity} fileRole="invoice" label={t("vehicles.records.addInvoice")} writable={writable} onAdd={(invoiceAttachmentIds) => update.mutateAsync({ ...target, invoiceAttachmentIds })} />
        <LinkedFiles household={household} entity={entity} fileRole="photo" accept="image" label={t("vehicles.records.addPhoto")} writable={writable} onAdd={(photoAttachmentIds) => update.mutateAsync({ ...target, photoAttachmentIds })} />
        <ErrorNote error={update.error} />
      </section>
      <ActivityTimeline household={household} entity={{ moduleId: "vehicles", entityType: "serviceRecord", entityId: record.id }} />
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Button variant="secondary" onClick={onEdit} data-testid="service-record-edit">
            {t("vehicles.common.edit")}
          </Button>
        ) : null}
        {record.canDelete && mayWrite(household, vehicle, "vehicles.record.delete") ? (
          <RemoveRecord
            title={t("vehicles.records.removeTitle", { title: record.title })}
            description={t("vehicles.records.removeBody")}
            cost={record.cost}
            pending={remove.isPending}
            error={remove.error}
            onRemove={(options) => remove.mutate({ ...target, ...options }, { onSuccess: onRemoved })}
          />
        ) : null}
      </div>
    </>
  );
}

/** Ficha de una intervención: datos, planes que cumplió, coste, ficheros y edición. */
export function ServiceRecordPage({ household, vehicleId, serviceRecordId, editing, onEditing, onRemoved }: { household: HouseholdView; vehicleId: string; serviceRecordId: string; editing: boolean; onEditing(editing: boolean): void; onRemoved(): void }) {
  const t = useTranslations();
  const record = useServiceRecord(household.id, vehicleId, serviceRecordId);
  const plans = useServicePlans(household.id, vehicleId, { enabled: editing });
  const [notice, showNotice] = useSavedNotice(serviceRecordId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} testId="service-record-page" {...(editing ? { title: t("vehicles.records.edit") } : {})}>
      {(vehicle) => (
        <Loaded query={record} notFound={t("vehicles.records.missing")}>
          {(data) =>
            editing ? (
              <Writable household={household} vehicle={vehicle} permission="vehicles.record.update">
                <Loaded query={plans}>
                  {({ items }) => (
                    <ServiceRecordForm
                      key={data.id}
                      household={household}
                      vehicle={vehicle}
                      plans={items}
                      record={data}
                      onCancel={() => onEditing(false)}
                      onSaved={(saved) => {
                        showNotice(saved);
                        onEditing(false);
                      }}
                    />
                  )}
                </Loaded>
              </Writable>
            ) : (
              <ServiceRecordView household={household} vehicle={vehicle} record={data} notice={notice} onEdit={() => onEditing(true)} onRemoved={onRemoved} />
            )
          }
        </Loaded>
      )}
    </VehicleScreen>
  );
}
