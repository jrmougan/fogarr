import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { usePetsSettings, useUpdatePetsSettings } from "@fogarr/module-pets/client/use-settings";
import { PET_WEIGHT_UNITS, type PetsSettings } from "@fogarr/module-pets/domain/settings";
import { PET_SPECIES } from "@fogarr/module-pets/domain/species";
import { LeadTimesField, TextAreaField } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, SelectField } from "@/ui";
import { PetsPage, ReadOnlyNote } from "../components/page";
import { ErrorNote, Loaded, mayDo } from "../components/shared";

const DAY = 1_440;

function SettingsForm({ household, settings }: { household: HouseholdView; settings: PetsSettings }) {
  const t = useTranslations();
  const update = useUpdatePetsSettings();
  const [draft, setDraft] = useState(settings);
  const [savedLeads] = useState(() => settings.defaultLeadTimeDays.map((days) => days * DAY));
  const set = (patch: Partial<PetsSettings>) => {
    update.reset();
    setDraft((current) => ({ ...current, ...patch }));
  };
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (update.isPending) return;
    // El conjunto de plantillas no se elige: no hay ninguno (RF-MAS-32 e).
    const { templateSet: _templateSet, ...values } = draft;
    update.mutate({ householdId: household.id, ...values, regionNote: draft.regionNote.trim() });
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="pets-settings-form">
      <Card>
        <SelectField label={t("pets.settings.weightUnit")} value={draft.weightUnit} options={PET_WEIGHT_UNITS.map((value) => ({ value, label: t(`pets.settings.unit.${value}`) }))} onChange={(event) => set({ weightUnit: PET_WEIGHT_UNITS.find((value) => value === event.target.value) ?? "kg" })} />
      </Card>
      <Card>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">{t("pets.settings.identification")}</legend>
          <p className="text-sm text-muted">{t("pets.settings.identificationHint")}</p>
          {PET_SPECIES.filter((species) => species !== "other").map((species) => (
            <CheckboxField
              key={species}
              label={t(`pets.species.${species}`)}
              checked={draft.identificationRequiredSpecies.includes(species)}
              onChange={(event) => set({ identificationRequiredSpecies: PET_SPECIES.filter((value) => (value === species ? event.target.checked : draft.identificationRequiredSpecies.includes(value))) })}
            />
          ))}
        </fieldset>
      </Card>
      <Card>
        <TextAreaField label={t("pets.settings.regionNote")} value={draft.regionNote} maxLength={500} onChange={(event) => set({ regionNote: event.target.value })} />
        <p className="text-sm text-muted">{t("pets.settings.regionNoteHint")}</p>
        <p className="text-sm text-muted">{t("pets.common.checkRules")}</p>
      </Card>
      <Card>
        <LeadTimesField value={draft.defaultLeadTimeDays.map((days) => days * DAY)} saved={savedLeads} legend={t("pets.settings.leads")} hint={t("pets.settings.leadsHint")} onChange={(minutes) => set({ defaultLeadTimeDays: minutes.map((value) => value / DAY) })} />
        <CheckboxField label={t("pets.settings.birthdays")} checked={draft.birthdayReminders} onChange={(event) => set({ birthdayReminders: event.target.checked })} />
      </Card>
      <Card>
        <CheckboxField label={t("pets.settings.createExpense")} description={t("pets.settings.createExpenseHint")} checked={draft.createExpenseByDefault} onChange={(event) => set({ createExpenseByDefault: event.target.checked })} />
      </Card>
      <ErrorNote error={update.error} />
      <Button type="submit" className="self-start" disabled={update.isPending}>
        {t("common.save")}
      </Button>
      <output className="text-sm" data-testid="settings-saved">
        {update.isSuccess ? t("pets.common.saved") : null}
      </output>
    </form>
  );
}

/** Ajustes del módulo. */
export function PetsSettingsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const settings = usePetsSettings(household.id);
  return (
    <PetsPage household={household} title={t("pets.nav.settings")} back="home" testId="pets-settings-page">
      {mayDo(household, "pets.settings.manage") ? <Loaded query={settings}>{(data) => <SettingsForm household={household} settings={data} />}</Loaded> : <ReadOnlyNote />}
    </PetsPage>
  );
}
