import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { useVaccinationForm, VACCINATION_KINDS, vaccinationCreateInput, vaccinationUpdateInput, type VaccinationDraft } from "@fogarr/module-pets/client/use-health-record-form";
import { useCreateVaccination, useUpdateVaccination } from "@fogarr/module-pets/client/use-vaccinations";
import type { CarePlan, PetDetail, Vaccination } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, TextField } from "@/ui";
import { DateField, FormActions, Section } from "./fields";
import { PendingFiles } from "./files";
import { PlanField, VetField } from "./record-fields";

export interface RecordFormProps {
  household: HouseholdView;
  pet: PetDetail;
  plans: readonly CarePlan[];
  /** La pauta desde la que se abre. */
  planId?: string | undefined;
  /** La visita en la que se hizo. */
  visit?: { id: string; visitDate: string } | undefined;
  onSaved(): void;
  onCancel(): void;
}

const DETAILS = [
  ["targets", 1_200],
  ["productName", 120],
  ["manufacturer", 120],
  ["batchNumber", 60],
  ["administeredBy", 120],
] as const satisfies ReadonlyArray<readonly [keyof VaccinationDraft, number]>;

/** Alta y edición de una vacuna (RF-MAS-20): basta el nombre; lo demás se copia de la cartilla si apetece. */
export function VaccinationForm({ household, pet, plans, planId, visit, vaccination, onSaved, onCancel }: RecordFormProps & { vaccination?: Vaccination }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const form = useVaccinationForm({ today, pet, plans, vaccination, planId, doneOn: visit?.visitDate });
  const [photos, setPhotos] = useState<readonly Attachment[]>([]);
  const create = useCreateVaccination();
  const update = useUpdateVaccination();
  const mutation = vaccination ? update : create;
  const [tried, setTried] = useState(false);
  const { draft } = form;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (form.problem) return;
    if (vaccination) {
      const changes = vaccinationUpdateInput(draft, vaccination);
      if (Object.keys(changes).length === 0) onCancel();
      else update.mutate({ householdId: household.id, vaccinationId: vaccination.id, ...changes }, { onSuccess: onSaved });
      return;
    }
    create.mutate(
      { householdId: household.id, ...vaccinationCreateInput(draft, pet.id), ...(visit ? { visitId: visit.id } : {}), ...(photos.length > 0 ? { photoAttachmentIds: photos.map((file) => file.id) } : {}) },
      { onSuccess: onSaved },
    );
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="vaccination-form">
      <Card>
        <TextField label={t("pets.vaccinations.name")} value={draft.name} maxLength={120} autoComplete="off" required onChange={(event) => form.set({ name: event.target.value })} />
        <DateField label={t("pets.common.date")} value={draft.administeredOn} max={today} required onChange={(administeredOn) => form.set({ administeredOn })} />
        <DateField label={t("pets.vaccinations.validUntilDate")} hint={t("pets.vaccinations.validHint")} value={draft.validUntilDate} min={draft.administeredOn} onChange={(validUntilDate) => form.set({ validUntilDate })} />
        <PlanField household={household} plans={plans} kinds={VACCINATION_KINDS} value={draft.carePlanId} plan={form.plan} nextDueDate={form.nextDueDate} onChange={(carePlanId) => form.set({ carePlanId })} />
        <VetField household={household} value={draft.contactId} onChange={(contactId) => form.set({ contactId })} />
        {vaccination ? null : <PendingFiles household={household} label={t("pets.vaccinations.addPhoto")} accept="image" camera files={photos} onChange={setPhotos} />}
      </Card>
      <Section title={t("pets.vaccinations.more")} open={vaccination !== undefined}>
        {DETAILS.map(([field, maxLength]) => (
          <TextField key={field} label={t(`pets.vaccinations.${field}`)} value={draft[field]} maxLength={maxLength} autoComplete="off" onChange={(event) => form.set({ [field]: event.target.value })} {...(field === "targets" ? { hint: t("pets.vaccinations.targetsHint") } : {})} />
        ))}
        <TextAreaField label={t("pets.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => form.set({ notes: event.target.value })} />
      </Section>
      <FormActions problem={tried && form.problem ? t(`pets.vaccinations.error.${form.problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
