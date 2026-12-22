import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { useCreateInsurancePolicy, useUpdateInsurancePolicy } from "@fogarr/module-pets/client/use-insurance";
import { policyCreateInput, policyUpdateInput, usePolicyForm } from "@fogarr/module-pets/client/use-policy-form";
import { PET_INSURANCE_TYPES, PET_PAYMENT_FREQUENCIES } from "@fogarr/module-pets/domain/enums";
import type { InsurancePolicy, Pet } from "@fogarr/module-pets/domain/types";
import { ContactPicker, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { AmountField } from "./amount-field";
import { DateField, FormActions } from "./fields";
import { PendingFiles } from "./files";
import { useFormat } from "./shared";

const INSURER_KINDS = ["insurer"] as const;

/** Alta y edición de una póliza (RF-MAS-70). `pets`: las de casa. */
export function PolicyForm({ household, pets, policy, onSaved, onCancel }: { household: HouseholdView; pets: readonly Pick<Pet, "id" | "name">[]; policy?: InsurancePolicy; onSaved(saved: InsurancePolicy): void; onCancel(): void }) {
  const t = useTranslations();
  const { decimal } = useFormat(household);
  const [only] = pets;
  const form = usePolicyForm({ policy, petIds: only && pets.length === 1 ? [only.id] : [], decimal });
  const { draft } = form;
  const [documents, setDocuments] = useState<readonly Attachment[]>([]);
  const create = useCreateInsurancePolicy();
  const update = useUpdateInsurancePolicy();
  const mutation = policy ? update : create;
  const [tried, setTried] = useState(false);
  // Una que ya no está en casa puede seguir en la póliza: se enseña para poder quitarla.
  const choices = [...pets, ...(policy?.pets ?? []).filter((pet) => !pets.some((other) => other.id === pet.id))];

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (form.problem) return;
    if (!policy) {
      create.mutate({ householdId: household.id, ...policyCreateInput(draft), ...(documents.length > 0 ? { documentAttachmentIds: documents.map((file) => file.id) } : {}) }, { onSuccess: onSaved });
      return;
    }
    const changes = policyUpdateInput(draft, policy, decimal);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ householdId: household.id, policyId: policy.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="policy-form">
      <Card>
        <TextField label={t("pets.insurance.field.insurerName")} value={draft.insurerName} maxLength={120} required autoComplete="off" onChange={(event) => form.set({ insurerName: event.target.value })} />
        <SelectField label={t("pets.insurance.field.type")} value={draft.type} options={PET_INSURANCE_TYPES.map((value) => ({ value, label: t(`pets.insuranceType.${value}`) }))} onChange={(event) => form.set({ type: PET_INSURANCE_TYPES.find((value) => value === event.target.value) ?? "OTHER" })} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t("pets.insurance.field.pets")}</legend>
          {choices.map((pet) => (
            <CheckboxField key={pet.id} label={pet.name} checked={draft.petIds.includes(pet.id)} onChange={(event) => form.set({ petIds: event.target.checked ? [...draft.petIds, pet.id] : draft.petIds.filter((id) => id !== pet.id) })} />
          ))}
        </fieldset>
        <TextField label={t("pets.insurance.field.policyNumber")} value={draft.policyNumber} maxLength={80} autoComplete="off" onChange={(event) => form.set({ policyNumber: event.target.value })} />
        <TextField label={t("pets.insurance.field.claimsPhone")} type="tel" value={draft.claimsPhone} maxLength={40} autoComplete="off" onChange={(event) => form.set({ claimsPhone: event.target.value })} />
        {can(household, "core.contact.read") ? <ContactPicker household={household} value={draft.insurerContactId} onChange={(insurerContactId) => form.set({ insurerContactId })} kinds={INSURER_KINDS} label={t("pets.insurance.field.insurerContact")} /> : null}
      </Card>
      <Card title={t("pets.insurance.dates")}>
        <DateField label={t("pets.insurance.field.startDate")} value={draft.startDate} onChange={(startDate) => form.set({ startDate })} />
        <DateField label={t("pets.insurance.field.renewalDate")} hint={t("pets.insurance.renewalHint")} value={draft.renewalDate} min={draft.startDate} onChange={(renewalDate) => form.set({ renewalDate })} />
        <CheckboxField label={t("pets.insurance.field.autoRenews")} description={t("pets.insurance.autoRenewsHint")} checked={draft.autoRenews} onChange={(event) => form.set({ autoRenews: event.target.checked })} />
        {policy ? <CheckboxField label={t("pets.insurance.field.cancelled")} description={t("pets.insurance.cancelledHint")} checked={draft.cancelled} onChange={(event) => form.set({ cancelled: event.target.checked })} /> : null}
      </Card>
      <Card title={t("pets.insurance.amounts")}>
        {can(household, "pets.cost.read") ? <AmountField householdId={household.id} label={t("pets.insurance.field.premium")} hint={t("pets.insurance.premiumHint")} value={draft.premium} onChange={(premium) => form.set({ premium })} /> : null}
        <SelectField label={t("pets.insurance.field.paymentFrequency")} value={draft.paymentFrequency} options={[{ value: "", label: t("pets.common.none") }, ...PET_PAYMENT_FREQUENCIES.map((value) => ({ value, label: t(`pets.paymentFrequency.${value}`) }))]} onChange={(event) => form.set({ paymentFrequency: PET_PAYMENT_FREQUENCIES.find((value) => value === event.target.value) ?? "" })} />
        <AmountField householdId={household.id} label={t("pets.insurance.field.coverageLimit")} value={draft.coverageLimit} onChange={(coverageLimit) => form.set({ coverageLimit })} />
        <AmountField householdId={household.id} label={t("pets.insurance.field.deductible")} value={draft.deductible} onChange={(deductible) => form.set({ deductible })} />
      </Card>
      <Card>
        <TextAreaField label={t("pets.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => form.set({ notes: event.target.value })} />
        {policy ? null : (
          <>
            <p className="text-sm text-muted">{t("pets.insurance.documentsHint")}</p>
            <PendingFiles household={household} label={t("pets.insurance.addDocument")} files={documents} onChange={setDocuments} />
          </>
        )}
      </Card>
      <FormActions problem={tried && form.problem ? t(`pets.insurance.error.${form.problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
