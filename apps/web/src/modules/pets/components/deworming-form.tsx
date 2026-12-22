import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateDeworming, useUpdateDeworming } from "@fogarr/module-pets/client/use-dewormings";
import { dewormingCreateInput, dewormingUpdateInput, useDewormingForm } from "@fogarr/module-pets/client/use-health-record-form";
import { PET_DEWORMING_TYPES, type Deworming } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import { Card, SelectField, TextField } from "@/ui";
import { DateField, FormActions, Section, WeightField } from "./fields";
import { PlanField, VetField } from "./record-fields";
import { useFormat } from "./shared";
import type { RecordFormProps } from "./vaccination-form";

/** Alta y edición de una desparasitación (RF-MAS-21): el tipo y el día bastan. */
export function DewormingForm({ household, pet, plans, planId, visit, deworming, onSaved, onCancel }: RecordFormProps & { deworming?: Deworming }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { weightUnit: unit, decimal } = useFormat(household);
  const form = useDewormingForm({ today, pet, plans, unit, decimal, deworming, planId, doneOn: visit?.visitDate });
  const create = useCreateDeworming();
  const update = useUpdateDeworming();
  const mutation = deworming ? update : create;
  const [tried, setTried] = useState(false);
  const { draft } = form;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (form.problem) return;
    if (deworming) {
      const changes = dewormingUpdateInput(draft, deworming, unit);
      if (Object.keys(changes).length === 0) onCancel();
      else update.mutate({ householdId: household.id, dewormingId: deworming.id, ...changes }, { onSuccess: onSaved });
      return;
    }
    create.mutate({ householdId: household.id, ...dewormingCreateInput(draft, pet.id, unit), ...(visit ? { visitId: visit.id } : {}) }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="deworming-form">
      <Card>
        <SelectField label={t("pets.dewormings.type")} value={draft.type} options={PET_DEWORMING_TYPES.map((value) => ({ value, label: t(`pets.dewormingType.${value}`) }))} onChange={(event) => form.set({ type: PET_DEWORMING_TYPES.find((value) => value === event.target.value) ?? "INTERNAL" })} />
        <DateField label={t("pets.common.date")} value={draft.administeredOn} max={today} required onChange={(administeredOn) => form.set({ administeredOn })} />
        <TextField label={t("pets.dewormings.productName")} value={draft.productName} maxLength={120} autoComplete="off" onChange={(event) => form.set({ productName: event.target.value })} />
        <DateField label={t("pets.dewormings.protectedUntilDate")} hint={t("pets.dewormings.protectedHint")} value={draft.protectedUntilDate} min={draft.administeredOn} onChange={(protectedUntilDate) => form.set({ protectedUntilDate })} />
        <PlanField household={household} plans={plans} kinds={form.planKinds} value={draft.carePlanId} plan={form.plan} nextDueDate={form.nextDueDate} onChange={(carePlanId) => form.set({ carePlanId })} />
      </Card>
      <Section title={t("pets.dewormings.more")} open={deworming !== undefined}>
        <TextField label={t("pets.dewormings.form")} hint={t("pets.dewormings.formHint")} value={draft.form} maxLength={60} autoComplete="off" onChange={(event) => form.set({ form: event.target.value })} />
        <WeightField label={t("pets.dewormings.weight")} unit={unit} value={draft.weight} onChange={(weight) => form.set({ weight })} />
        <VetField household={household} value={draft.contactId} onChange={(contactId) => form.set({ contactId })} />
        <TextAreaField label={t("pets.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => form.set({ notes: event.target.value })} />
      </Section>
      <FormActions problem={tried && form.problem ? t(`pets.dewormings.error.${form.problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
