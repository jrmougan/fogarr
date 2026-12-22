import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useInspection, useInspections, useRemoveInspection, useUpdateInspection } from "@fogarr/module-vehicles/client/use-inspections";
import type { InspectionDetail } from "@fogarr/module-vehicles/contract";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { CostBadge } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { LinkedFiles } from "../components/files";
import { InspectionForm } from "../components/inspection-form";
import { InspectionRow, RecheckNotice, ResultBadge } from "../components/inspection-row";
import { costWithNotice, keepNotice, SavedWarnings, useSavedNotice, type Notice } from "../components/saved-notice";
import { ContactLine, DataRow, EmptyState, ErrorNote, Loaded, mayWrite, PagedList, useFormat, useVehiclesConfig } from "../components/shared";
import { VehicleScreen, Writable } from "../components/vehicle-screen";

function NextInspection({ vehicle }: { vehicle: VehicleDetail }) {
  const t = useTranslations();
  const { day } = useFormat();
  const { nextInspectionDate: next, suggestedInspectionDate: suggested } = vehicle;
  return (
    <p className="text-sm" data-testid="inspection-next">
      {vehicle.isInspectionExempt
        ? t("vehicles.inspections.exempt")
        : next
          ? t("vehicles.inspections.next", { date: day(next) })
          : suggested
            ? t("vehicles.inspections.suggestedNext", { date: day(suggested) })
            : t("vehicles.inspections.noNext")}
    </p>
  );
}

/** Inspecciones de un vehículo (RF-VEH-20 a RF-VEH-22): la próxima, la que falta por superar y las hechas. */
export function InspectionsPage({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const { inspectionName } = useVehiclesConfig(household.id);
  const inspections = useInspections(household.id, vehicleId);
  const items = (inspections.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <VehicleScreen
      household={household}
      vehicleId={vehicleId}
      tab="papers"
      title={inspectionName}
      testId="inspections-page"
      action={(vehicle) =>
        vehicle.hasInspection && mayWrite(household, vehicle, "vehicles.record.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/vehicles/$vehicleId/inspections/new" params={{ householdId: household.id, vehicleId }} data-testid="inspection-new">
              {t("vehicles.inspections.new", { name: inspectionName })}
            </Link>
          </Button>
        ) : null
      }
    >
      {(vehicle) => (
        <>
          {vehicle.pendingRecheck ? <RecheckNotice inspection={vehicle.pendingRecheck} /> : null}
          {vehicle.hasInspection && vehicle.archivedAt === null ? <NextInspection vehicle={vehicle} /> : null}
          <PagedList query={inspections} isEmpty={items.length === 0} empty={<EmptyState text={t(vehicle.hasInspection ? "vehicles.inspections.empty" : "vehicles.errors.SECTION_DISABLED")} testId="inspections-empty" />}>
            <ul className="flex flex-col gap-2">
              {items.map((inspection) => (
                <InspectionRow key={inspection.id} householdId={household.id} inspection={inspection} />
              ))}
            </ul>
          </PagedList>
        </>
      )}
    </VehicleScreen>
  );
}

export function InspectionNewPage({ household, vehicleId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; onSaved(inspectionId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const { inspectionName } = useVehiclesConfig(household.id);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" title={t("vehicles.inspections.new", { name: inspectionName })} testId="inspection-new-page">
      {(vehicle) =>
        vehicle.hasInspection ? (
          <Writable household={household} vehicle={vehicle} permission="vehicles.record.create">
            <InspectionForm
              household={household}
              vehicle={vehicle}
              onSaved={(saved) => {
                keepNotice(saved);
                onSaved(saved.id);
              }}
              onCancel={onCancel}
            />
          </Writable>
        ) : (
          <EmptyState text={t("vehicles.errors.SECTION_DISABLED")} testId="section-disabled" />
        )
      }
    </VehicleScreen>
  );
}

function InspectionView({ household, vehicle, inspection, notice, onEdit, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; inspection: InspectionDetail; notice: Notice | undefined; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const { inspectionName } = useVehiclesConfig(household.id);
  const { date, day, km } = useFormat();
  const update = useUpdateInspection();
  const remove = useRemoveInspection();
  const target = { householdId: household.id, vehicleId: vehicle.id, inspectionId: inspection.id };
  const writable = inspection.canUpdate && mayWrite(household, vehicle, "vehicles.record.update");
  const cost = costWithNotice(inspection.cost, notice);
  return (
    <>
      <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold break-words">
        {inspectionName} · {date(inspection.inspectionDate)}
        <ResultBadge result={inspection.result} />
      </h1>
      <SavedWarnings notice={notice} />
      {inspection.isPendingRecheck ? <RecheckNotice inspection={inspection} /> : null}
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("vehicles.inspections.field.date")}>{day(inspection.inspectionDate)}</DataRow>
          <DataRow label={t("vehicles.inspections.field.validUntilDate")}>{inspection.validUntilDate ? day(inspection.validUntilDate) : null}</DataRow>
          <DataRow label={t("vehicles.inspections.field.recheckByDate")}>{inspection.recheckByDate ? day(inspection.recheckByDate) : null}</DataRow>
          <DataRow label={t("vehicles.inspections.field.station")}>{inspection.stationContact ? <ContactLine household={household} contact={inspection.stationContact} /> : null}</DataRow>
          <DataRow label={t("vehicles.common.km")}>{inspection.odometerKm === null ? null : km(inspection.odometerKm)}</DataRow>
          <DataRow label={t("vehicles.inspections.field.reportNumber")}>{inspection.reportNumber}</DataRow>
          <DataRow label={t("vehicles.inspections.field.defects")}>{inspection.defects}</DataRow>
        </dl>
      </Card>
      {cost ? (
        <Card title={t("vehicles.records.cost")}>
          <CostBadge householdId={household.id} cost={cost} />
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("vehicles.inspections.report")}</h2>
        <LinkedFiles
          household={household}
          entity={{ refModule: "vehicles", refType: "inspection", refId: inspection.id }}
          fileRole="document"
          label={t("vehicles.inspections.addReport")}
          writable={writable}
          onAdd={(documentAttachmentIds) => update.mutateAsync({ ...target, documentAttachmentIds })}
        />
        <ErrorNote error={update.error} />
      </section>
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Button variant="secondary" onClick={onEdit} data-testid="inspection-edit">
            {t("vehicles.common.edit")}
          </Button>
        ) : null}
        {inspection.canDelete && mayWrite(household, vehicle, "vehicles.record.delete") ? (
          <RemoveRecord
            title={t("vehicles.inspections.removeTitle", { date: date(inspection.inspectionDate) })}
            description={t("vehicles.inspections.removeBody")}
            linked={inspection.cost?.status === "LINKED"}
            pending={remove.isPending}
            error={remove.error}
            onRemove={(options) => remove.mutate({ ...target, ...options }, { onSuccess: onRemoved })}
          />
        ) : null}
      </div>
    </>
  );
}

/** Ficha de una inspección: datos, aviso si falta superarla, coste, informe y edición. */
export function InspectionPage({ household, vehicleId, inspectionId, editing, onEditing, onRemoved }: { household: HouseholdView; vehicleId: string; inspectionId: string; editing: boolean; onEditing(editing: boolean): void; onRemoved(): void }) {
  const t = useTranslations();
  const { inspectionName } = useVehiclesConfig(household.id);
  const inspection = useInspection(household.id, vehicleId, inspectionId);
  const [notice, showNotice] = useSavedNotice(inspectionId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" testId="inspection-page" {...(editing ? { title: t("vehicles.inspections.edit", { name: inspectionName }) } : {})}>
      {(vehicle) => (
        <Loaded query={inspection} notFound={t("vehicles.inspections.missing")}>
          {(data) =>
            editing ? (
              <Writable household={household} vehicle={vehicle} permission="vehicles.record.update">
                <InspectionForm
                  key={data.id}
                  household={household}
                  vehicle={vehicle}
                  inspection={data}
                  onCancel={() => onEditing(false)}
                  onSaved={(saved) => {
                    showNotice(saved);
                    onEditing(false);
                  }}
                />
              </Writable>
            ) : (
              <InspectionView household={household} vehicle={vehicle} inspection={data} notice={notice} onEdit={() => onEditing(true)} onRemoved={onRemoved} />
            )
          }
        </Loaded>
      )}
    </VehicleScreen>
  );
}
