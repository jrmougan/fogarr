import { useTranslations } from "use-intl";
import { QUICK_FACT_KEYS, VEHICLE_SECTION_KEYS, type VehicleDraftField, type VehicleFormState, type VehicleProblem } from "@fogarr/module-vehicles/client/use-vehicle-form";
import type { CountryProfile } from "@fogarr/module-vehicles/domain/country-profiles/types";
import { energiesFor } from "@fogarr/module-vehicles/domain/energy";
import { VEHICLE_FUEL_TYPES, VEHICLE_OWNERSHIP_KINDS, VEHICLE_TYPES } from "@fogarr/module-vehicles/domain/types";
import { AttachmentUploader, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, CheckboxField, Icon, SelectField, TextField, type TextFieldProps } from "@/ui";
import { AmountField, DateField, OdometerField } from "./fields";
import { typeIcon, VehiclePhoto } from "./page";
import { useEnumLabel, useFormat } from "./shared";

// Los campos de la ficha, por grupos: el alta enseña los básicos y la edición, todos.

interface GroupProps {
  form: VehicleFormState;
}

/** Tipo, en rejilla de iconos (flujo B). */
export function TypeField({ form }: GroupProps) {
  const t = useTranslations();
  const label = useEnumLabel();
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">{t("vehicles.form.type")}</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {VEHICLE_TYPES.map((type) => (
          <label key={type} className="flex min-h-11 cursor-pointer items-center gap-1.5 rounded-card border border-border px-2 py-2 text-sm has-checked:border-primary has-checked:font-medium has-checked:text-primary has-focus-visible:outline-2 has-focus-visible:outline-primary">
            <input type="radio" name="vehicle-type" value={type} checked={form.draft.type === type} onChange={() => form.set({ type })} className="sr-only" />
            <Icon name={typeIcon(type)} />
            <span className="min-w-0 break-words">{label("type", type)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Un campo de texto del borrador, con su etiqueta `vehicles.form.<campo>`. */
function DraftText({ form, field, ...props }: GroupProps & { field: Exclude<VehicleDraftField, "type" | "fuelType" | "isInspectionExempt" | "isTaxExempt" | "ownershipKind" | "photoAttachmentId">; hint?: string } & Pick<TextFieldProps, "inputMode" | "maxLength" | "required" | "autoCapitalize">) {
  const t = useTranslations();
  return <TextField label={t(`vehicles.form.${field}`)} value={form.draft[field]} autoComplete="off" onChange={(event) => form.set({ [field]: event.target.value })} {...props} />;
}

/** Lo que se propone: se aplica al confirmarlo. */
function Suggestion({ text, onUse, testId }: { text: string; onUse(): void; testId: string }) {
  const t = useTranslations();
  return (
    <p className="flex flex-wrap items-center gap-x-3 text-sm" data-testid={testId}>
      <span>{text}</span>
      <Button variant="ghost" onClick={onUse}>
        {t("vehicles.form.use")}
      </Button>
    </p>
  );
}

export function NameField({ form }: GroupProps) {
  const t = useTranslations();
  return <DraftText form={form} field="name" maxLength={60} required hint={t("vehicles.form.nameHint")} />;
}

export function IdentityFields({ form, full = false }: GroupProps & { full?: boolean }) {
  const t = useTranslations();
  const label = useEnumLabel();
  return (
    <>
      {form.hasPlate ? <DraftText form={form} field="plate" maxLength={24} autoCapitalize="characters" {...(form.warnings.includes("PLATE_FORMAT_UNUSUAL") ? { hint: t("vehicles.warning.PLATE_FORMAT_UNUSUAL") } : {})} /> : null}
      <DraftText form={form} field="make" maxLength={60} />
      <DraftText form={form} field="model" maxLength={60} />
      {full ? (
        <>
          <DraftText form={form} field="trim" maxLength={80} />
          <DraftText form={form} field="modelYear" inputMode="numeric" />
          <DraftText form={form} field="color" maxLength={30} />
          <DraftText form={form} field="vin" maxLength={32} autoCapitalize="characters" {...(form.warnings.includes("VIN_SUSPICIOUS") ? { hint: t("vehicles.warning.VIN_SUSPICIOUS") } : {})} />
        </>
      ) : null}
      <SelectField
        label={t("vehicles.form.fuelType")}
        value={form.fuelType}
        options={VEHICLE_FUEL_TYPES.map((value) => ({ value, label: label("fuel", value) }))}
        onChange={(event) => form.set({ fuelType: VEHICLE_FUEL_TYPES.find((value) => value === event.target.value) ?? null })}
      />
      <DateField label={t("vehicles.form.firstRegistrationDate")} value={form.draft.firstRegistrationDate} onChange={(firstRegistrationDate) => form.set({ firstRegistrationDate })} />
    </>
  );
}

/** Próxima inspección: a mano o la que propone el país, sin aplicarla sola (RF-VEH-20). */
export function InspectionFields({ form, profile, inspectionName, exemption = false }: GroupProps & { profile: CountryProfile; inspectionName: string; exemption?: boolean }) {
  const t = useTranslations();
  const { date } = useFormat();
  const suggested = form.suggestions.nextInspectionDate;
  if (!form.sections.hasInspection) return null;
  return (
    <>
      {form.draft.isInspectionExempt ? null : (
        <>
          <DateField label={t("vehicles.form.nextInspectionDate", { inspection: inspectionName })} value={form.draft.nextInspectionDate} onChange={(nextInspectionDate) => form.set({ nextInspectionDate })} />
          {suggested ? <Suggestion testId="suggest-inspection" text={t("vehicles.form.suggestedDate", { date: date(suggested) })} onUse={() => form.set({ nextInspectionDate: suggested })} /> : null}
        </>
      )}
      {exemption ? <CheckboxField label={t("vehicles.form.inspectionExempt", { inspection: inspectionName })} checked={form.draft.isInspectionExempt} onChange={(event) => form.set({ isInspectionExempt: event.target.checked })} /> : null}
      <LabelField form={form} profile={profile} />
    </>
  );
}

/** Exención del impuesto de circulación, con el nombre que tiene en el país. */
export function TaxFields({ form, profile }: GroupProps & { profile: CountryProfile }) {
  const t = useTranslations();
  if (!form.sections.hasTax) return null;
  return <CheckboxField label={t("vehicles.form.taxExempt", { tax: t(`vehicles.profile.${profile.key}.taxName`) })} checked={form.draft.isTaxExempt} onChange={(event) => form.set({ isTaxExempt: event.target.checked })} />;
}

/** Distintivo ambiental, solo si el país lo tiene (RF-VEH-26 a y b). */
function LabelField({ form, profile }: GroupProps & { profile: CountryProfile }) {
  const t = useTranslations();
  if (profile.environmentalLabels.length === 0) return null;
  const name = (value: string) => (t.has(`vehicles.profile.${profile.key}.label.${value}`) ? t(`vehicles.profile.${profile.key}.label.${value}`) : value);
  const current = form.draft.environmentalLabel;
  const values = current && !profile.environmentalLabels.includes(current) ? [current, ...profile.environmentalLabels] : profile.environmentalLabels;
  const suggested = form.suggestions.environmentalLabel;
  return (
    <>
      <SelectField
        label={t("vehicles.form.environmentalLabel")}
        value={current}
        options={[{ value: "", label: t("vehicles.common.optional") }, ...values.map((value) => ({ value, label: name(value) }))]}
        onChange={(event) => form.set({ environmentalLabel: event.target.value })}
      />
      {suggested ? <Suggestion testId="suggest-label" text={t("vehicles.form.suggestedLabel", { label: name(suggested) })} onUse={() => form.set({ environmentalLabel: suggested })} /> : null}
    </>
  );
}

export function CurrentOdometerField({ form }: GroupProps) {
  const t = useTranslations();
  if (!form.sections.tracksOdometer) return null;
  return <OdometerField label={t("vehicles.form.currentOdometer")} value={form.draft.currentOdometer} onChange={(currentOdometer) => form.set({ currentOdometer })} />;
}

export function TechnicalFields({ form, householdId }: GroupProps & { householdId: string }) {
  const t = useTranslations();
  const electric = energiesFor(form.fuelType).includes("ELECTRICITY");
  return (
    <>
      <DraftText form={form} field="displacementCc" inputMode="numeric" />
      <DraftText form={form} field="powerKw" inputMode="numeric" />
      <DraftText form={form} field="fiscalHorsepower" inputMode="decimal" />
      <DraftText form={form} field="tankCapacity" inputMode="decimal" />
      {electric || form.draft.batteryCapacity !== "" ? <DraftText form={form} field="batteryCapacity" inputMode="decimal" /> : null}
      {electric || form.draft.homeElectricityPrice !== "" ? <DraftText form={form} field="homeElectricityPrice" inputMode="decimal" hint={t("vehicles.form.homeElectricityPriceHint")} /> : null}
      {form.sections.tracksOdometer ? <DraftText form={form} field="estimatedAnnualKm" inputMode="numeric" hint={t("vehicles.form.estimatedAnnualKmHint")} /> : null}
      <SelectField
        label={t("vehicles.form.ownershipKind")}
        value={form.draft.ownershipKind}
        options={VEHICLE_OWNERSHIP_KINDS.map((value) => ({ value, label: t(`vehicles.ownership.${value}`) }))}
        onChange={(event) => form.set({ ownershipKind: VEHICLE_OWNERSHIP_KINDS.find((value) => value === event.target.value) ?? "OWNED" })}
      />
      <DateField label={t("vehicles.form.purchaseDate")} value={form.draft.purchaseDate} onChange={(purchaseDate) => form.set({ purchaseDate })} />
      <AmountField householdId={householdId} label={t("vehicles.form.purchasePrice")} hint={t("vehicles.form.purchasePriceHint")} value={form.draft.purchasePrice} onChange={(purchasePrice) => form.set({ purchasePrice })} />
      {form.sections.tracksOdometer ? <OdometerField label={t("vehicles.form.purchaseOdometer")} hint={t("vehicles.form.purchaseOdometerHint")} value={form.draft.purchaseOdometer} onChange={(purchaseOdometer) => form.set({ purchaseOdometer })} /> : null}
      <AmountField householdId={householdId} label={t("vehicles.form.estimatedValue")} hint={t("vehicles.form.estimatedValueHint")} value={form.draft.estimatedValue} onChange={(estimatedValue) => form.set({ estimatedValue })} />
      <DateField label={t("vehicles.form.estimatedValueDate")} value={form.draft.estimatedValueDate} onChange={(estimatedValueDate) => form.set({ estimatedValueDate })} />
    </>
  );
}

/** Datos útiles: se leen en la ficha sin entrar a editar. */
export function QuickFactFields({ form }: GroupProps) {
  const t = useTranslations();
  return (
    <>
      {QUICK_FACT_KEYS.filter((key) => key !== "notes").map((key) => (
        <TextField key={key} label={t(`vehicles.form.fact.${key}`)} value={form.draft.quickFacts[key]} maxLength={key === "oilSpec" ? 80 : 40} autoComplete="off" onChange={(event) => form.setFact(key, event.target.value)} />
      ))}
      <DraftText form={form} field="oilCapacity" inputMode="decimal" />
      <TextAreaField label={t("vehicles.form.fact.notes")} value={form.draft.quickFacts.notes} maxLength={1_000} onChange={(event) => form.setFact("notes", event.target.value)} />
    </>
  );
}

/** Qué se lleva de este vehículo (RF-VEH-02 b). */
export function SectionFields({ form, profile, inspectionName }: GroupProps & { profile: CountryProfile; inspectionName: string }) {
  const t = useTranslations();
  return (
    <>
      <p className="text-sm text-muted">{t("vehicles.form.sectionsHint")}</p>
      {VEHICLE_SECTION_KEYS.map((key) => (
        <CheckboxField key={key} label={key === "hasInspection" ? inspectionName : key === "hasTax" ? t(`vehicles.profile.${profile.key}.taxName`) : t(`vehicles.form.section.${key}`)} checked={form.sections[key]} onChange={(event) => form.setSection(key, event.target.checked)} />
      ))}
    </>
  );
}

export function PhotoField({ form, household }: GroupProps & { household: HouseholdView }) {
  const t = useTranslations();
  const { photoAttachmentId, type } = form.draft;
  if (!can(household, "core.attachment.upload")) return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <VehiclePhoto householdId={household.id} vehicle={{ type, photoAttachmentId }} />
      <AttachmentUploader householdId={household.id} accept="image" label={t(photoAttachmentId ? "vehicles.form.changePhoto" : "vehicles.files.addPhoto")} onUploaded={(file) => form.set({ photoAttachmentId: file.id })} />
      {photoAttachmentId ? (
        <Button variant="ghost" onClick={() => form.set({ photoAttachmentId: null })}>
          {t("vehicles.form.removePhoto")}
        </Button>
      ) : null}
    </div>
  );
}

export function NotesField({ form }: GroupProps) {
  const t = useTranslations();
  return <TextAreaField label={t("vehicles.common.notes")} value={form.draft.notes} maxLength={5_000} onChange={(event) => form.set({ notes: event.target.value })} />;
}

/** «Revisa «Potencia»…», para el pie del formulario; `null` sin problemas. */
export function useVehicleProblem(inspectionName: string): (field: VehicleProblem | null) => string | null {
  const t = useTranslations();
  return (field) => (field === null ? null : field === "name" ? t("vehicles.form.nameMissing") : field === "plans" || field === "plansOdometer" ? t(`vehicles.templates.error.${field}`) : t("vehicles.common.invalidField", { field: t(`vehicles.form.${field}`, { inspection: inspectionName }) }));
}
