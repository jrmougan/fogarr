import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useVehicleForm } from "@fogarr/module-vehicles/client/use-vehicle-form";
import { useCreateVehicle, useReplaceDrivers, useUpdateVehicle, useVehicle } from "@fogarr/module-vehicles/client/use-vehicles";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { ArchiveSection } from "../components/archive-section";
import { DriversField } from "../components/drivers-field";
import { FormActions, Section } from "../components/fields";
import { ReadOnlyNote, VehiclesPage } from "../components/page";
import { TemplatePlansSection } from "../components/plan-templates";
import { RemoveVehicleSection } from "../components/remove-vehicle-section";
import { ErrorNote, Loaded, mayDo, mayWrite, useFormat, useVehiclesConfig } from "../components/shared";
import { CurrentOdometerField, IdentityFields, InspectionFields, NameField, NotesField, PhotoField, QuickFactFields, SectionFields, TaxFields, TechnicalFields, TypeField, useVehicleProblem } from "../components/vehicle-fields";

/** Alta (flujo B): con tipo y nombre basta; lo demás, plegado. */
export function VehicleNewPage({ household, onSaved, onCancel }: { household: HouseholdView; onSaved(vehicleId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const { profile, inspectionName } = useVehiclesConfig(household.id);
  const form = useVehicleForm({ profileKey: profile.key, today, decimalSeparator: decimal });
  const create = useCreateVehicle();
  const [tried, setTried] = useState(false);
  const problemText = useVehicleProblem(inspectionName);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (create.isPending || form.problem) return;
    create.mutate({ householdId: household.id, ...form.createInput() }, { onSuccess: (saved) => onSaved(saved.id) });
  }

  return (
    <VehiclesPage household={household} title={t("vehicles.form.newTitle")} back="garage" testId="vehicle-new-page">
      {!mayDo(household, "vehicles.vehicle.create") ? (
        <Card>
          <ReadOnlyNote />
        </Card>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="vehicle-form">
          <Card>
            <TypeField form={form} />
            <NameField form={form} />
          </Card>
          <Section title={t("vehicles.form.completeNow")} testId="vehicle-complete">
            <IdentityFields form={form} />
            <CurrentOdometerField form={form} />
            <InspectionFields form={form} profile={profile} inspectionName={inspectionName} />
            <DriversField householdId={household.id} value={form.draft.drivers} onChange={(drivers) => form.set({ drivers })} />
          </Section>
          <TemplatePlansSection form={form} />
          <FormActions problem={tried ? problemText(form.problem) : null} error={create.error} pending={create.isPending} label={t("vehicles.form.create")} onCancel={onCancel} />
        </form>
      )}
    </VehiclesPage>
  );
}

function DriversCard({ household, vehicle }: { household: HouseholdView; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const replace = useReplaceDrivers();
  const [drivers, setDrivers] = useState<VehicleDetail["drivers"]>(vehicle.drivers);
  return (
    <Card>
      <DriversField
        householdId={household.id}
        value={drivers}
        onChange={(next) => {
          replace.reset();
          setDrivers(next);
        }}
      />
      <ErrorNote error={replace.error} />
      <Button variant="secondary" className="self-start" disabled={replace.isPending} onClick={() => replace.mutate({ householdId: household.id, vehicleId: vehicle.id, drivers })} data-testid="drivers-save">
        {t("vehicles.form.saveDrivers")}
      </Button>
      <output className="text-sm">{replace.isSuccess ? t("vehicles.common.saved") : null}</output>
    </Card>
  );
}

function EditForm({ household, vehicle, onDone, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; onDone(): void; onRemoved(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const { profile, inspectionName } = useVehiclesConfig(household.id);
  const form = useVehicleForm({ vehicle, profileKey: profile.key, today, decimalSeparator: decimal });
  const update = useUpdateVehicle();
  const [tried, setTried] = useState(false);
  const problemText = useVehicleProblem(inspectionName);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (update.isPending || form.problem) return;
    const changes = form.updateInput();
    if (Object.keys(changes).length === 0) onDone();
    else update.mutate({ householdId: household.id, vehicleId: vehicle.id, ...changes }, { onSuccess: onDone });
  }

  return (
    <>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="vehicle-form">
        <Card>
          <NameField form={form} />
          <PhotoField form={form} household={household} />
          <IdentityFields form={form} full />
          <InspectionFields form={form} profile={profile} inspectionName={inspectionName} exemption />
          <TaxFields form={form} profile={profile} />
        </Card>
        <Section title={t("vehicles.form.technical")}>
          <TechnicalFields form={form} householdId={household.id} />
        </Section>
        <Section title={t("vehicles.detail.facts")}>
          <QuickFactFields form={form} />
        </Section>
        <Section title={t("vehicles.form.sections")} testId="vehicle-sections">
          <TypeField form={form} />
          <SectionFields form={form} profile={profile} inspectionName={inspectionName} />
        </Section>
        <Card>
          <NotesField form={form} />
        </Card>
        <FormActions problem={tried ? problemText(form.problem) : null} error={update.error} pending={update.isPending} onCancel={onDone} />
      </form>
      <DriversCard household={household} vehicle={vehicle} />
      {mayDo(household, "vehicles.vehicle.archive") ? <ArchiveSection household={household} vehicle={vehicle} onArchived={onDone} /> : null}
      <RemoveVehicleSection household={household} vehicle={vehicle} onRemoved={onRemoved} />
    </>
  );
}

/** Edición de la ficha, conductores, archivado y borrado. */
export function VehicleEditPage({ household, vehicleId, onDone, onRemoved }: { household: HouseholdView; vehicleId: string; onDone(): void; onRemoved(): void }) {
  const t = useTranslations();
  const vehicle = useVehicle(household.id, vehicleId);
  return (
    <VehiclesPage household={household} title={t("vehicles.form.editTitle")} back={{ vehicleId, name: vehicle.data?.name }} testId="vehicle-edit-page">
      <Loaded query={vehicle} notFound={t("vehicles.common.missing")}>
        {(data) =>
          mayWrite(household, data, "vehicles.vehicle.update") ? (
            <EditForm key={data.id} household={household} vehicle={data} onDone={onDone} onRemoved={onRemoved} />
          ) : (
            <Card>
              <ReadOnlyNote />
            </Card>
          )
        }
      </Loaded>
    </VehiclesPage>
  );
}
