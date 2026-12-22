import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useFormatter, useLocale, useTranslations } from "use-intl";
import { useAdminSettings, useSetAdminSettings } from "@fogarr/core/client";
import { isKnownValue, type InstanceSettings } from "@fogarr/core/contract";
import { HOUSEHOLD_CREATION_POLICIES, type HouseholdCreationPolicy } from "@fogarr/core/kernel";
import type { WebRegistry } from "@/core/household";
import { Button, Card, SelectField, TextField } from "@/ui";
import { ErrorNote, Fact, parseQuotaMb, QueryNote, QuotaInvalid, RichText } from "./admin-parts";
import { formatMegabytes } from "./format-bytes";

function SettingsForm({ settings }: { settings: InstanceSettings }) {
  const t = useTranslations();
  const router = useRouter();
  const save = useSetAdminSettings();
  // Un valor que esta web no conoce no se elige por su cuenta: hay que escoger uno.
  const [creation, setCreation] = useState<HouseholdCreationPolicy | "">(isKnownValue(HOUSEHOLD_CREATION_POLICIES, settings.householdCreation) ? settings.householdCreation : "");
  const [quotaText, setQuotaText] = useState(settings.defaultAttachmentQuotaMb === null ? "" : String(settings.defaultAttachmentQuotaMb));
  const [invalid, setInvalid] = useState(false);
  const [saved, setSaved] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (save.isPending || creation === "") return;
    setSaved(false);
    const quota = parseQuotaMb(quotaText);
    setInvalid(quota === undefined);
    if (quota === undefined) return;
    save.mutate(
      { householdCreation: creation, defaultAttachmentQuotaMb: quota },
      {
        onSuccess: async () => {
          setSaved(true);
          // `me.canCreateHouseholds` llega a las pantallas por la guarda de la ruta.
          await router.invalidate();
        },
      },
    );
  }

  return (
    <Card>
      <form className="flex flex-col gap-4" onSubmit={submit} data-testid="admin-settings-form">
        <SelectField
          label={t("core.admin.settings.householdCreation")}
          hint={t("core.admin.settings.creationHint")}
          value={creation}
          onChange={(event) => setCreation(event.target.value as HouseholdCreationPolicy | "")}
          options={[...(creation === "" ? [{ value: "", label: t("core.admin.settings.unknown") }] : []), ...HOUSEHOLD_CREATION_POLICIES.map((value) => ({ value, label: t(`core.admin.settings.${value}`) }))]}
        />
        <TextField
          label={t("core.admin.settings.defaultQuota")}
          hint={t("core.admin.settings.defaultQuotaHint")}
          inputMode="numeric"
          autoComplete="off"
          value={quotaText}
          aria-invalid={invalid}
          onChange={(event) => setQuotaText(event.target.value)}
        />
        {invalid ? <QuotaInvalid /> : null}
        {save.isError ? <ErrorNote error={save.error} /> : null}
        <output className="text-sm text-muted empty:hidden" data-testid="admin-settings-saved">
          {saved ? t("core.admin.settings.saved") : null}
        </output>
        <Button type="submit" className="self-start" disabled={save.isPending || creation === ""}>
          {t(save.isPending ? "core.admin.settings.saving" : "common.save")}
        </Button>
      </form>
    </Card>
  );
}

function EnvironmentCard({ environment, registry }: { environment: InstanceSettings["environment"]; registry: WebRegistry }) {
  const t = useTranslations();
  const format = useFormatter();
  const locale = useLocale();
  const nameOf = (moduleId: string) => {
    const descriptor = registry.descriptors.find((candidate) => candidate.id === moduleId);
    return descriptor ? t(descriptor.nameKey) : moduleId;
  };
  const registration = `core.admin.settings.registrationValues.${environment.registration}`;
  const rows: Array<[label: string, variable: string, value: string]> = [
    ["instanceName", "FOGARR_INSTANCE_NAME", environment.instanceName],
    ["registration", "FOGARR_REGISTRATION", t.has(registration) ? t(registration) : environment.registration],
    ["maxMembers", "FOGARR_MAX_MEMBERS", format.number(environment.maxMembers)],
    ["maxUpload", "FOGARR_MAX_UPLOAD_MB", formatMegabytes(locale, environment.maxUploadMb)],
    ["disabledModules", "FOGARR_DISABLED_MODULES", environment.disabledModules.length > 0 ? format.list(environment.disabledModules.map(nameOf)) : t("core.admin.settings.noDisabledModules")],
  ];
  return (
    <Card title={t("core.admin.settings.environmentTitle")}>
      <p className="text-sm text-muted">
        <RichText id="core.admin.settings.environmentIntro" />
      </p>
      <dl data-testid="admin-environment">
        {rows.map(([label, variable, value]) => (
          <Fact
            key={variable}
            label={
              <>
                {t(`core.admin.settings.${label}`)}
                <code className="block text-xs">{variable}</code>
              </>
            }
          >
            {value}
          </Fact>
        ))}
      </dl>
    </Card>
  );
}

/** Ajustes de la instancia (RF-NUC-22 y 77, `/admin/settings`) y, de solo lectura, lo que fija el entorno. */
export function AdminSettingsPage({ registry }: { registry: WebRegistry }) {
  const query = useAdminSettings();
  if (!query.data) return <QueryNote query={query} />;
  return (
    <div className="flex flex-col gap-4" data-testid="admin-settings">
      <SettingsForm settings={query.data} />
      <EnvironmentCard environment={query.data.environment} registry={registry} />
    </div>
  );
}
