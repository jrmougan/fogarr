import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateProperty, useUpdateProperty } from "@fogarr/module-maintenance/client/use-properties";
import { SUGGESTED_ROOM_KINDS } from "@fogarr/module-maintenance/domain/catalogs";
import { MAINTENANCE_PROPERTY_KINDS, MAINTENANCE_PROPERTY_TENURES, type MaintenancePropertyKind, type MaintenancePropertyTenure, type Property } from "@fogarr/module-maintenance/domain/types";
import { TextAreaField, toggled } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { FormActions } from "./form-actions";
import { changedFields, wholeNumber } from "./task-draft";

interface PropertyDraft {
  name: string;
  kind: MaintenancePropertyKind;
  tenure: MaintenancePropertyTenure;
  addressLine: string;
  postalCode: string;
  city: string;
  country: string;
  cadastralRef: string;
  builtYear: string;
  surfaceM2: string;
  notes: string;
}

const toDraft = (property: Property | undefined): PropertyDraft => ({
  name: property?.name ?? "",
  kind: MAINTENANCE_PROPERTY_KINDS.find((kind) => kind === property?.kind) ?? (property ? "OTHER" : "SECOND_RESIDENCE"),
  tenure: MAINTENANCE_PROPERTY_TENURES.find((tenure) => tenure === property?.tenure) ?? (property ? "OTHER" : "OWNED"),
  addressLine: property?.addressLine ?? "",
  postalCode: property?.postalCode ?? "",
  city: property?.city ?? "",
  country: property?.country ?? "",
  cadastralRef: property?.cadastralRef ?? "",
  builtYear: property?.builtYear ? String(property.builtYear) : "",
  surfaceM2: property?.surfaceM2 ? String(property.surfaceM2) : "",
  notes: property?.notes ?? "",
});

const optional = (value: string) => value.trim() || null;
const toInput = (draft: PropertyDraft) => ({
  name: draft.name.trim(),
  kind: draft.kind,
  tenure: draft.tenure,
  addressLine: optional(draft.addressLine),
  postalCode: optional(draft.postalCode),
  city: optional(draft.city),
  country: optional(draft.country.toUpperCase()),
  cadastralRef: optional(draft.cadastralRef),
  builtYear: draft.builtYear.trim() === "" ? null : Number(draft.builtYear),
  surfaceM2: draft.surfaceM2.trim() === "" ? null : Number(draft.surfaceM2),
  notes: optional(draft.notes),
});

function draftError(draft: PropertyDraft): "name" | "country" | "builtYear" | "surface" | null {
  if (draft.name.trim() === "") return "name";
  if (draft.country.trim() !== "" && !/^[A-Za-z]{2}$/.test(draft.country.trim())) return "country";
  if (draft.builtYear.trim() !== "" && wholeNumber(draft.builtYear, 1000, 2200) === null) return "builtYear";
  return draft.surfaceM2.trim() !== "" && wholeNumber(draft.surfaceM2, 1, 1_000_000) === null ? "surface" : null;
}

/** Vivienda (RF-MAN-02 y 04): al crearla, se ofrecen las estancias habituales (RF-MAN-03 a). */
export function PropertyForm({ household, property, onSaved, onCancel }: { household: HouseholdView; property?: Property; onSaved(property: Property): void; onCancel(): void }) {
  const t = useTranslations();
  const create = useCreateProperty();
  const update = useUpdateProperty();
  const [original] = useState(() => toDraft(property));
  const [draft, setDraft] = useState(original);
  const [rooms, setRooms] = useState<readonly string[]>(SUGGESTED_ROOM_KINDS);
  const [problem, setProblem] = useState<ReturnType<typeof draftError>>(null);
  const mutation = property ? update : create;
  const set = (patch: Partial<PropertyDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = draftError(draft);
    setProblem(found);
    if (found) return;
    if (!property) {
      const chosen = SUGGESTED_ROOM_KINDS.filter((kind) => rooms.includes(kind)).map((kindKey) => ({ name: t(`maintenance.roomKind.${kindKey}`), kindKey }));
      create.mutate({ householdId: household.id, ...toInput(draft), rooms: chosen }, { onSuccess: onSaved });
      return;
    }
    const changes = changedFields(toInput(draft), toInput(original));
    if (Object.keys(changes).length === 0) onSaved(property);
    else update.mutate({ householdId: household.id, propertyId: property.id, ...changes }, { onSuccess: onSaved });
  }
  return (
    <Card>
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="property-form">
        <TextField label={t("maintenance.properties.name")} value={draft.name} maxLength={80} required onChange={(event) => set({ name: event.target.value })} />
        <SelectField
          label={t("maintenance.properties.kind")}
          value={draft.kind}
          options={MAINTENANCE_PROPERTY_KINDS.map((value) => ({ value, label: t(`maintenance.propertyKind.${value}`) }))}
          onChange={(event) => set({ kind: MAINTENANCE_PROPERTY_KINDS.find((value) => value === event.target.value) ?? "OTHER" })}
        />
        {property ? null : (
          <fieldset className="grid gap-2 sm:grid-cols-2" data-testid="suggested-rooms">
            <legend className="mb-2 text-sm font-medium">{t("maintenance.properties.suggestedRooms")}</legend>
            {SUGGESTED_ROOM_KINDS.map((kind) => (
              <CheckboxField key={kind} label={t(`maintenance.roomKind.${kind}`)} checked={rooms.includes(kind)} onChange={(event) => setRooms((current) => toggled(current, kind, event.target.checked))} />
            ))}
          </fieldset>
        )}
        <details open={property ? true : undefined}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm">{t("maintenance.assets.moreDetails")}</summary>
          <div className="flex flex-col gap-3">
            <SelectField
              label={t("maintenance.properties.tenure")}
              value={draft.tenure}
              options={MAINTENANCE_PROPERTY_TENURES.map((value) => ({ value, label: t(`maintenance.propertyTenure.${value}`) }))}
              onChange={(event) => set({ tenure: MAINTENANCE_PROPERTY_TENURES.find((value) => value === event.target.value) ?? "OTHER" })}
            />
            <TextField label={t("maintenance.properties.address")} value={draft.addressLine} maxLength={200} autoComplete="off" onChange={(event) => set({ addressLine: event.target.value })} />
            <TextField label={t("maintenance.properties.postalCode")} value={draft.postalCode} maxLength={20} autoComplete="off" onChange={(event) => set({ postalCode: event.target.value })} />
            <TextField label={t("maintenance.properties.city")} value={draft.city} maxLength={100} autoComplete="off" onChange={(event) => set({ city: event.target.value })} />
            <TextField label={t("maintenance.properties.country")} hint={t("maintenance.properties.countryHint")} value={draft.country} maxLength={2} autoComplete="off" onChange={(event) => set({ country: event.target.value })} />
            <TextField label={t("maintenance.properties.cadastralRef")} value={draft.cadastralRef} maxLength={40} autoComplete="off" onChange={(event) => set({ cadastralRef: event.target.value })} />
            <TextField label={t("maintenance.properties.builtYear")} type="number" inputMode="numeric" value={draft.builtYear} onChange={(event) => set({ builtYear: event.target.value })} />
            <TextField label={t("maintenance.properties.surface")} type="number" inputMode="numeric" value={draft.surfaceM2} onChange={(event) => set({ surfaceM2: event.target.value })} />
            <TextAreaField label={t("maintenance.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => set({ notes: event.target.value })} />
          </div>
        </details>
        <FormActions problem={problem ? t(`maintenance.properties.error.${problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
      </form>
    </Card>
  );
}
