import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useCarePlans } from "@fogarr/module-pets/client/use-care-plans";
import { useDeworming, useRemoveDeworming } from "@fogarr/module-pets/client/use-dewormings";
import { useRemoveVaccination, useUpdateVaccination, useVaccination } from "@fogarr/module-pets/client/use-vaccinations";
import { useVisit } from "@fogarr/module-pets/client/use-visits";
import type { CarePlan, Deworming, PetDetail, Vaccination } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { DewormingForm } from "../components/deworming-form";
import { LinkedFiles } from "../components/files";
import { ReadOnlyNote } from "../components/page";
import { PetScreen } from "../components/pet-screen";
import { actionLinkClass, ContactLine, DataRow, Loaded, mayWrite, useEnumLabel, useFormat } from "../components/shared";
import { VaccinationForm, type RecordFormProps } from "../components/vaccination-form";
import type { PetRecordPageProps } from "./care-plan-pages";

/** Las pautas de la mascota: sin ellas el formulario propondría la que no es, así que se esperan. */
export function WithPlans({ household, pet, children }: { household: HouseholdView; pet: PetDetail; children(plans: CarePlan[]): ReactNode }) {
  const t = useTranslations();
  const plans = useCarePlans(household.id, pet.id);
  if (plans.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  return children((plans.data?.pages ?? []).flatMap((page) => page.items));
}

type NewRecordProps = PetRecordPageProps & { planId?: string | undefined; visitId?: string | undefined };

function NewRecord({ household, petId, planId, visitId, onSaved, onClose, title, testId, children }: NewRecordProps & { title: string; testId: string; children(props: RecordFormProps): ReactNode }) {
  const visit = useVisit(household.id, visitId ?? "", { enabled: visitId !== undefined });
  return (
    <PetScreen household={household} petId={petId} tab="health" title={title} testId={testId}>
      {(pet) => {
        if (!mayWrite(household, pet, "pets.health.create")) return <ReadOnlyNote />;
        const form = (seen?: { id: string; visitDate: string; petId: string }) => (
          <WithPlans household={household} pet={pet}>
            {(plans) => children({ household, pet, plans, planId, visit: seen?.petId === pet.id ? seen : undefined, onSaved, onCancel: onClose })}
          </WithPlans>
        );
        return visitId === undefined ? form() : <Loaded query={visit}>{form}</Loaded>;
      }}
    </PetScreen>
  );
}

export function VaccinationNewPage(props: NewRecordProps) {
  const t = useTranslations();
  return (
    <NewRecord {...props} title={t("pets.vaccinations.new")} testId="vaccination-new-page">
      {(form) => <VaccinationForm {...form} />}
    </NewRecord>
  );
}
export function DewormingNewPage(props: NewRecordProps) {
  const t = useTranslations();
  return (
    <NewRecord {...props} title={t("pets.dewormings.new")} testId="deworming-new-page">
      {(form) => <DewormingForm {...form} />}
    </NewRecord>
  );
}

/** Lo común de los dos registros: pauta, clínica, visita y notas. */
function SharedRows({ household, record }: { household: HouseholdView; record: Vaccination | Deworming }) {
  const t = useTranslations();
  return (
    <>
      <DataRow label={t("pets.carePlans.fulfills")}>{record.carePlanName}</DataRow>
      <DataRow label={t("pets.visits.clinic")}>{record.contact ? <ContactLine household={household} contact={record.contact} /> : null}</DataRow>
      <DataRow label={t("pets.common.notes")}>{record.notes}</DataRow>
    </>
  );
}
function VisitLink({ household, visitId }: { household: HouseholdView; visitId: string | null }) {
  const t = useTranslations();
  if (!visitId) return null;
  return (
    <Link to="/h/$householdId/pets/visits/$visitId" params={{ householdId: household.id, visitId }} className={actionLinkClass}>
      {t("pets.visits.see")}
    </Link>
  );
}

type DetailProps<T> = { household: HouseholdView; pet: PetDetail; record: T } & Pick<PetRecordPageProps, "onSaved" | "onClose">;

function VaccinationDetail({ household, pet, record, onSaved, onClose }: DetailProps<Vaccination>) {
  const t = useTranslations();
  const { date } = useFormat(household);
  const [editing, setEditing] = useState(false);
  const update = useUpdateVaccination();
  const remove = useRemoveVaccination();
  const target = { householdId: household.id, vaccinationId: record.id };
  if (editing) return <WithPlans household={household} pet={pet}>{(plans) => <VaccinationForm household={household} pet={pet} plans={plans} vaccination={record} onSaved={onSaved} onCancel={() => setEditing(false)} />}</WithPlans>;
  return (
    <>
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("pets.vaccinations.name")}>{record.name}</DataRow>
          <DataRow label={t("pets.common.date")}>{date(record.administeredOn)}</DataRow>
          <DataRow label={t("pets.vaccinations.validUntilDate")}>{record.validUntilDate ? date(record.validUntilDate) : null}</DataRow>
          <DataRow label={t("pets.vaccinations.targets")}>{record.targets.join(", ")}</DataRow>
          <DataRow label={t("pets.vaccinations.productName")}>{record.productName}</DataRow>
          <DataRow label={t("pets.vaccinations.manufacturer")}>{record.manufacturer}</DataRow>
          <DataRow label={t("pets.vaccinations.batchNumber")}>{record.batchNumber}</DataRow>
          <DataRow label={t("pets.vaccinations.administeredBy")}>{record.administeredBy}</DataRow>
          <SharedRows household={household} record={record} />
        </dl>
        <VisitLink household={household} visitId={record.visitId} />
      </Card>
      <Card title={t("pets.vaccinations.photos")}>
        <LinkedFiles household={household} entity={{ refModule: "pets", refType: "vaccination", refId: record.id }} fileRole="photo" label={t("pets.vaccinations.addPhoto")} accept="image" writable={record.canUpdate} onAdd={(photoAttachmentIds) => update.mutateAsync({ ...target, photoAttachmentIds })} />
      </Card>
      <RecordActions record={record} onEdit={() => setEditing(true)} title={t("pets.vaccinations.removeTitle")} pending={remove.isPending} error={remove.error} onRemove={() => remove.mutate(target, { onSuccess: onClose })} />
    </>
  );
}

function DewormingDetail({ household, pet, record, onSaved, onClose }: DetailProps<Deworming>) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, weight } = useFormat(household);
  const [editing, setEditing] = useState(false);
  const remove = useRemoveDeworming();
  if (editing) return <WithPlans household={household} pet={pet}>{(plans) => <DewormingForm household={household} pet={pet} plans={plans} deworming={record} onSaved={onSaved} onCancel={() => setEditing(false)} />}</WithPlans>;
  return (
    <>
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("pets.dewormings.type")}>{label("dewormingType", record.type)}</DataRow>
          <DataRow label={t("pets.common.date")}>{date(record.administeredOn)}</DataRow>
          <DataRow label={t("pets.dewormings.protectedUntilDate")}>{record.protectedUntilDate ? date(record.protectedUntilDate) : null}</DataRow>
          <DataRow label={t("pets.dewormings.productName")}>{record.productName}</DataRow>
          <DataRow label={t("pets.dewormings.form")}>{record.form}</DataRow>
          <DataRow label={t("pets.dewormings.weight")}>{record.weightGrams === null ? null : weight(record.weightGrams)}</DataRow>
          <SharedRows household={household} record={record} />
        </dl>
        <VisitLink household={household} visitId={record.visitId} />
      </Card>
      <RecordActions record={record} onEdit={() => setEditing(true)} title={t("pets.dewormings.removeTitle")} pending={remove.isPending} error={remove.error} onRemove={() => remove.mutate({ householdId: household.id, dewormingId: record.id }, { onSuccess: onClose })} />
    </>
  );
}

function RecordActions({ record, title, onEdit, pending, error, onRemove }: { record: { canUpdate: boolean; canDelete: boolean; carePlanId: string | null; documentCount?: number }; title: string; onEdit(): void; pending: boolean; error: unknown; onRemove(): void }) {
  const t = useTranslations();
  return (
    <>
      {record.canUpdate ? (
        <Button variant="secondary" className="self-start" onClick={onEdit} data-testid="record-edit">
          {t("pets.common.edit")}
        </Button>
      ) : null}
      {record.canDelete ? <RemoveRecord title={title} documentCount={record.documentCount ?? 0} {...(record.carePlanId ? { description: t("pets.carePlans.recordRemoveHint") } : {})} pending={pending} error={error} onRemove={onRemove} /> : null}
    </>
  );
}

export function VaccinationPage({ vaccinationId, ...props }: PetRecordPageProps & { vaccinationId: string }) {
  const t = useTranslations();
  const record = useVaccination(props.household.id, vaccinationId);
  return (
    <PetScreen household={props.household} petId={props.petId} tab="health" title={t("pets.entity.vaccination")} testId="vaccination-page">
      {(pet) => (
        <Loaded query={record} notFound={t("pets.common.recordMissing")}>
          {(data) => <VaccinationDetail {...props} pet={pet} record={data} />}
        </Loaded>
      )}
    </PetScreen>
  );
}
export function DewormingPage({ dewormingId, ...props }: PetRecordPageProps & { dewormingId: string }) {
  const t = useTranslations();
  const record = useDeworming(props.household.id, dewormingId);
  return (
    <PetScreen household={props.household} petId={props.petId} tab="health" title={t("pets.entity.deworming")} testId="deworming-page">
      {(pet) => (
        <Loaded query={record} notFound={t("pets.common.recordMissing")}>
          {(data) => <DewormingDetail {...props} pet={pet} record={data} />}
        </Loaded>
      )}
    </PetScreen>
  );
}
