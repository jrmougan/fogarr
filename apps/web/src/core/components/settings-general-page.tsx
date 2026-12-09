import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useHousehold, useUpdateHousehold } from "@fogarr/core/client";
import type { HouseholdDetail } from "@fogarr/core/contract";
import { LOCALES, type Locale } from "@fogarr/core/i18n";
import { errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, SelectField, TextField } from "@/ui";
import { localeName, timeZoneOptions } from "./intl-options";

function GeneralForm({ household, detail }: { household: HouseholdView; detail: HouseholdDetail }) {
  const t = useTranslations();
  const router = useRouter();
  const update = useUpdateHousehold();
  const editable = can(household, "core.household.update");
  const [name, setName] = useState(detail.name);
  const [timezone, setTimezone] = useState(detail.timezone);
  const [locale, setLocale] = useState(detail.locale);
  const [icon, setIcon] = useState(detail.icon ?? "");
  const [saved, setSaved] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (update.isPending) return;
    setSaved(false);
    update.mutate(
      { householdId: household.id, name: name.trim(), timezone, locale: locale as Locale, icon: icon.trim() || null },
      {
        onSuccess: async () => {
          // La carcasa lee el hogar en la guarda de la ruta: se vuelve a ejecutar.
          await router.invalidate();
          setSaved(true);
        },
      },
    );
  }

  return (
    <Card>
      <form className="flex flex-col gap-4" onSubmit={submit} data-testid="settings-general">
        <TextField label={t("core.settings.householdName")} value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} disabled={!editable} />
        <SelectField label={t("core.settings.timezone")} value={timezone} onChange={(event) => setTimezone(event.target.value)} options={timeZoneOptions(detail.timezone)} disabled={!editable} />
        <SelectField
          label={t("core.settings.locale")}
          value={locale}
          onChange={(event) => setLocale(event.target.value)}
          options={[...new Set<string>([...LOCALES, detail.locale])].map((value) => ({ value, label: localeName(value as Locale) }))}
          disabled={!editable}
        />
        <TextField label={t("core.settings.icon")} value={icon} onChange={(event) => setIcon(event.target.value)} maxLength={16} disabled={!editable} />
        {update.isError ? (
          <p role="alert" className="text-sm text-danger">
            {errorText(update.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
        {saved ? (
          <output className="text-sm text-muted" data-testid="settings-saved">
            {t("core.settings.saved")}
          </output>
        ) : null}
        {editable ? (
          <Button type="submit" className="self-start" disabled={update.isPending || name.trim().length === 0}>
            {update.isPending ? t("core.settings.saving") : t("common.save")}
          </Button>
        ) : null}
      </form>
    </Card>
  );
}

/** Datos del hogar (RF-NUC-24). Sin `core.household.update` se ven, pero no se editan. */
export function SettingsGeneralPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const { data } = useHousehold(household.id);
  if (!data) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  return <GeneralForm household={household} detail={data} />;
}
