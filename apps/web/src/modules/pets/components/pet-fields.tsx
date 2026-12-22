import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { PetDraft, PetFormState } from "@fogarr/module-pets/client/use-pet-form";
import { PET_SPECIES } from "@fogarr/module-pets/domain/species";
import { PET_SEXES } from "@fogarr/module-pets/domain/types";
import { AttachmentUploader, ContactPicker, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, CheckboxField, SelectField, TextField } from "@/ui";
import { DateField } from "./fields";
import { PetPhoto } from "./page";

// Los campos de la ficha, por grupos: los usan el alta en tres pasos y la edición.

interface GroupProps {
  form: PetFormState;
}
type TextKey = { [K in keyof PetDraft]: PetDraft[K] extends string ? (string extends PetDraft[K] ? K : never) : never }[keyof PetDraft];

function DraftText({ form, field, maxLength, required = false, hint }: GroupProps & { field: TextKey; maxLength: number; required?: boolean; hint?: string }) {
  const t = useTranslations();
  return <TextField label={t(`pets.form.${field}`)} value={form.draft[field]} maxLength={maxLength} required={required} autoComplete="off" onChange={(event) => form.set({ [field]: event.target.value })} {...(hint ? { hint } : {})} />;
}
function DraftArea({ form, field, maxLength }: GroupProps & { field: TextKey; maxLength: number }) {
  const t = useTranslations();
  return <TextAreaField label={t(`pets.form.${field}`)} value={form.draft[field]} maxLength={maxLength} onChange={(event) => form.set({ [field]: event.target.value })} />;
}

/** Foto (RF-MAS-05): sin ella, el icono de la especie. */
export function PhotoField({ form, household }: GroupProps & { household: HouseholdView }) {
  const t = useTranslations();
  const { draft } = form;
  if (!can(household, "core.attachment.upload") && !draft.photoAttachmentId) return null;
  const upload = { householdId: household.id, accept: "image" as const, onUploaded: ({ id }: { id: string }) => form.set({ photoAttachmentId: id }) };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">{t("pets.form.photo")}</p>
      <div className="flex flex-wrap items-start gap-3">
        <PetPhoto householdId={household.id} pet={draft} className="size-20" />
        {can(household, "core.attachment.upload") ? (
          <>
            <AttachmentUploader {...upload} capture label={t("pets.files.takePhoto")} />
            <AttachmentUploader {...upload} label={t("pets.form.choosePhoto")} />
          </>
        ) : null}
        {draft.photoAttachmentId ? (
          <Button variant="ghost" onClick={() => form.set({ photoAttachmentId: null })} data-testid="pet-photo-remove">
            {t("pets.form.removePhoto")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function BasicFields({ form, today }: GroupProps & { today: PlainDate }) {
  const t = useTranslations();
  const { draft } = form;
  return (
    <>
      <DraftText form={form} field="name" maxLength={60} required />
      <SelectField
        label={t("pets.form.species")}
        value={draft.speciesKey}
        options={PET_SPECIES.map((value) => ({ value, label: t(`pets.species.${value}`) }))}
        onChange={(event) => form.set({ speciesKey: PET_SPECIES.find((value) => value === event.target.value) ?? "other" })}
      />
      {draft.speciesKey === "other" ? <DraftText form={form} field="speciesCustom" maxLength={60} required /> : null}
      <DateField label={t("pets.form.birthDate")} value={draft.birthDate} max={today} onChange={(birthDate) => form.set({ birthDate })} />
      {draft.birthDate ? <CheckboxField label={t("pets.form.isBirthDateApproximate")} description={t("pets.form.approximateHint")} checked={draft.isBirthDateApproximate} onChange={(event) => form.set({ isBirthDateApproximate: event.target.checked })} /> : null}
    </>
  );
}

export function AboutFields({ form, today }: GroupProps & { today: PlainDate }) {
  const t = useTranslations();
  const { draft } = form;
  return (
    <>
      <DraftText form={form} field="breed" maxLength={80} />
      <SelectField label={t("pets.form.sex")} value={draft.sex} options={PET_SEXES.map((value) => ({ value, label: t(`pets.sex.${value}`) }))} onChange={(event) => form.set({ sex: PET_SEXES.find((value) => value === event.target.value) ?? "UNKNOWN" })} />
      <SelectField
        label={t("pets.form.neutered")}
        value={draft.neutered}
        options={(["", "yes", "no"] as const).map((value) => ({ value, label: t(value === "" ? "pets.common.none" : `pets.form.neuteredValue.${value}`) }))}
        onChange={(event) => form.set({ neutered: (["yes", "no"] as const).find((value) => value === event.target.value) ?? "" })}
      />
      <DateField label={t("pets.form.arrivalDate")} value={draft.arrivalDate} max={today} onChange={(arrivalDate) => form.set({ arrivalDate })} />
      <DraftArea form={form} field="description" maxLength={500} />
    </>
  );
}

/** Identificación: ningún campo es obligatorio (RF-MAS-04). */
export function IdentificationFields({ form, today }: GroupProps & { today: PlainDate }) {
  const t = useTranslations();
  return (
    <>
      <p className="text-sm text-muted">{t("pets.common.checkRules")}</p>
      <DraftText form={form} field="microchipNumber" maxLength={40} hint={t("pets.form.microchipHint")} />
      <DateField label={t("pets.form.microchipDate")} value={form.draft.microchipDate} max={today} onChange={(microchipDate) => form.set({ microchipDate })} />
      <DraftText form={form} field="microchipLocation" maxLength={80} />
      <DraftText form={form} field="passportNumber" maxLength={60} />
      <DraftText form={form} field="registryName" maxLength={120} />
      <DraftText form={form} field="registryNumber" maxLength={60} />
    </>
  );
}

export function HealthFields({ form }: GroupProps) {
  const t = useTranslations();
  return (
    <>
      <p className="text-sm text-muted">{t("pets.form.healthHint")}</p>
      <DraftArea form={form} field="allergies" maxLength={1_000} />
      <DraftArea form={form} field="chronicConditions" maxLength={1_000} />
    </>
  );
}

const VET_KINDS = ["vetClinic", "vetEmergency"] as const;

/** Responsable (a quien van los avisos) y veterinario habitual (RF-MAS-61). */
export function PeopleFields({ form, household }: GroupProps & { household: HouseholdView }) {
  const t = useTranslations();
  const { draft } = form;
  const members = useMembers(household.id, { includeInactive: true });
  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || member.id === draft.primaryCarerMemberId);
  return (
    <>
      <SelectField
        label={t("pets.form.primaryCarer")}
        hint={t("pets.form.primaryCarerHint")}
        value={draft.primaryCarerMemberId ?? ""}
        options={[{ value: "", label: t("pets.form.everyone") }, ...people.map((member) => ({ value: member.id, label: member.displayName }))]}
        onChange={(event) => form.set({ primaryCarerMemberId: event.target.value || null })}
      />
      {can(household, "core.contact.read") ? <ContactPicker household={household} value={draft.primaryVetContactId} onChange={(primaryVetContactId) => form.set({ primaryVetContactId })} kinds={VET_KINDS} label={t("pets.form.primaryVet")} /> : null}
      <DraftArea form={form} field="notes" maxLength={5_000} />
    </>
  );
}
