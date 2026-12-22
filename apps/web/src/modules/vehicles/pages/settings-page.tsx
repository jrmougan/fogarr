import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useUpdateVehiclesSettings, useVehiclesSettings } from "@fogarr/module-vehicles/client/use-settings";
import { COUNTRY_PROFILES } from "@fogarr/module-vehicles/domain/country-profiles/index";
import { CONSUMPTION_FORMATS, type VehiclesSettings } from "@fogarr/module-vehicles/domain/settings";
import { LeadTimesField } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, SelectField, TextField } from "@/ui";
import { parseInteger } from "../components/numbers";
import { ReadOnlyNote, VehiclesPage } from "../components/page";
import { ErrorNote, Loaded, mayDo } from "../components/shared";

const LEADS = ["itv", "insurance", "service", "tax", "fine"] as const;
const RECORDS = ["refuel", "homeCharge", "serviceRecord", "inspection", "insurancePolicy", "taxPayment", "fine", "otherCost"] as const;

function SettingsForm({ household, settings }: { household: HouseholdView; settings: VehiclesSettings }) {
  const t = useTranslations();
  const update = useUpdateVehiclesSettings();
  const [saved, setSaved] = useState(settings);
  const [draft, setDraft] = useState(settings);
  const [km, setKm] = useState(String(settings.dueSoonKm));
  const [days, setDays] = useState(String(settings.dueSoonDays));
  const [nudge, setNudge] = useState(String(settings.odometerNudgeDays));
  const [problem, setProblem] = useState<"km" | "days" | "nudge" | null>(null);
  const set = (patch: Partial<VehiclesSettings>) => {
    update.reset();
    setDraft((current) => ({ ...current, ...patch }));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (update.isPending) return;
    const dueSoonKm = parseInteger(km, 0, 10_000);
    const dueSoonDays = parseInteger(days, 0, 180);
    const odometerNudgeDays = parseInteger(nudge, 0, 365);
    setProblem(dueSoonKm === null ? "km" : dueSoonDays === null ? "days" : odometerNudgeDays === null ? "nudge" : null);
    if (dueSoonKm === null || dueSoonDays === null || odometerNudgeDays === null) return;
    update.mutate({ householdId: household.id, ...draft, dueSoonKm, dueSoonDays, odometerNudgeDays }, { onSuccess: setSaved });
  }

  const inspection = t(`vehicles.profile.${draft.countryProfile}.inspectionName`);
  const tax = t(`vehicles.profile.${draft.countryProfile}.taxName`);
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="vehicles-settings-form">
      <Card>
        <SelectField
          label={t("vehicles.settings.country")}
          hint={t("vehicles.settings.countryHint")}
          value={draft.countryProfile}
          options={COUNTRY_PROFILES.map((value) => ({ value, label: t(`vehicles.profile.${value}.name`) }))}
          onChange={(event) => set({ countryProfile: COUNTRY_PROFILES.find((value) => value === event.target.value) ?? "GENERIC" })}
        />
        <SelectField
          label={t("vehicles.settings.consumption")}
          value={draft.consumptionFormat}
          options={CONSUMPTION_FORMATS.map((value) => ({ value, label: t(`vehicles.settings.format.${value}`) }))}
          onChange={(event) => set({ consumptionFormat: CONSUMPTION_FORMATS.find((value) => value === event.target.value) ?? "PER_100_KM" })}
        />
      </Card>
      <Card title={t("vehicles.settings.soon")}>
        <p className="text-sm text-muted">{t("vehicles.settings.soonHint")}</p>
        <TextField label={t("vehicles.settings.soonKm")} type="number" inputMode="numeric" min={0} max={10_000} value={km} onChange={(event) => setKm(event.target.value)} />
        <TextField label={t("vehicles.settings.soonDays")} type="number" inputMode="numeric" min={0} max={180} value={days} onChange={(event) => setDays(event.target.value)} />
      </Card>
      <Card>
        <TextField label={t("vehicles.settings.nudge")} hint={t("vehicles.settings.nudgeHint")} type="number" inputMode="numeric" min={0} max={365} value={nudge} onChange={(event) => setNudge(event.target.value)} />
      </Card>
      {LEADS.map((key) => (
        <Card key={key}>
          <LeadTimesField
            value={draft.leadTimes[key]}
            saved={saved.leadTimes[key]}
            legend={t(`vehicles.settings.leads.${key}`, { inspection, tax })}
            hint={t("vehicles.settings.leadsHint")}
            onChange={(minutes) => set({ leadTimes: { ...draft.leadTimes, [key]: minutes } })}
          />
        </Card>
      ))}
      <Card title={t("vehicles.settings.expenses")}>
        <p className="text-sm text-muted">{t("vehicles.settings.expensesHint")}</p>
        {RECORDS.map((key) => (
          <CheckboxField
            key={key}
            label={key === "inspection" ? inspection : key === "taxPayment" ? tax : t(`vehicles.settings.expense.${key}`)}
            checked={draft.createExpenseByDefault[key]}
            onChange={(event) => set({ createExpenseByDefault: { ...draft.createExpenseByDefault, [key]: event.target.checked } })}
          />
        ))}
      </Card>
      {problem ? (
        <p role="alert" className="text-sm text-danger">
          {t(`vehicles.settings.error.${problem}`)}
        </p>
      ) : (
        <ErrorNote error={update.error} />
      )}
      <Button type="submit" className="self-start" disabled={update.isPending}>
        {t("common.save")}
      </Button>
      <output className="text-sm">{update.isSuccess && !problem ? t("vehicles.settings.saved") : null}</output>
    </form>
  );
}

/** Ajustes del módulo (apartado 4.3): país, unidades, avisos y «Añadir a Gastos». */
export function VehiclesSettingsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const settings = useVehiclesSettings(household.id);
  return (
    <VehiclesPage household={household} title={t("vehicles.settings.title")} back="garage" testId="vehicles-settings-page">
      {mayDo(household, "vehicles.settings.manage") ? <Loaded query={settings}>{(data) => <SettingsForm household={household} settings={data} />}</Loaded> : <ReadOnlyNote />}
    </VehiclesPage>
  );
}
