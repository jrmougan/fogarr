import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMaintenanceSettings, useUpdateMaintenanceSettings } from "@fogarr/module-maintenance/client/use-overview";
import type { MaintenanceSettings } from "@fogarr/module-maintenance/domain/types";
import { LeadTimesField } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, TextField } from "@/ui";
import { TabbedPage } from "../components/page";
import { ErrorNote, Loaded, mayDo } from "../components/shared";
import { wholeNumber } from "../components/task-draft";

const MAX_LEADS = 5;

function SettingsForm({ household, settings }: { household: HouseholdView; settings: MaintenanceSettings }) {
  const t = useTranslations();
  const update = useUpdateMaintenanceSettings();
  const [saved, setSaved] = useState(settings);
  const [taskLeadTimes, setTaskLeadTimes] = useState<readonly number[]>(settings.taskLeadTimes);
  const [warrantyLeadTimes, setWarrantyLeadTimes] = useState<readonly number[]>(settings.warrantyLeadTimes);
  const [contractLeadTimes, setContractLeadTimes] = useState<readonly number[]>(settings.contractLeadTimes);
  const [months, setMonths] = useState(String(settings.legalWarrantyMonths));
  const [days, setDays] = useState(String(settings.warrantySoonDays));
  const [problem, setProblem] = useState<"months" | "days" | "leads" | null>(null);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (update.isPending) return;
    const legalWarrantyMonths = wholeNumber(months, 0, 240);
    const warrantySoonDays = wholeNumber(days, 1, 365);
    const tooMany = [taskLeadTimes, warrantyLeadTimes, contractLeadTimes].some((leads) => leads.length > MAX_LEADS);
    setProblem(legalWarrantyMonths === null ? "months" : warrantySoonDays === null ? "days" : tooMany ? "leads" : null);
    if (legalWarrantyMonths === null || warrantySoonDays === null || tooMany) return;
    update.mutate({ householdId: household.id, taskLeadTimes: [...taskLeadTimes], warrantyLeadTimes: [...warrantyLeadTimes], contractLeadTimes: [...contractLeadTimes], legalWarrantyMonths, warrantySoonDays }, { onSuccess: setSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="maintenance-settings-form">
      <Card>
        <LeadTimesField value={taskLeadTimes} saved={saved.taskLeadTimes} legend={t("maintenance.settings.taskLeads")} hint={t("maintenance.settings.taskLeadsHint")} onChange={setTaskLeadTimes} />
      </Card>
      <Card>
        <LeadTimesField value={warrantyLeadTimes} saved={saved.warrantyLeadTimes} legend={t("maintenance.settings.warrantyLeads")} hint={t("maintenance.settings.futureHint")} onChange={setWarrantyLeadTimes} />
        <TextField label={t("maintenance.settings.legalMonths")} hint={t("maintenance.settings.legalMonthsHint")} type="number" inputMode="numeric" min={0} max={240} value={months} onChange={(event) => setMonths(event.target.value)} />
        <TextField label={t("maintenance.settings.soonDays")} hint={t("maintenance.settings.soonDaysHint")} type="number" inputMode="numeric" min={1} max={365} value={days} onChange={(event) => setDays(event.target.value)} />
      </Card>
      <Card>
        <LeadTimesField value={contractLeadTimes} saved={saved.contractLeadTimes} legend={t("maintenance.settings.contractLeads")} hint={t("maintenance.settings.contractLeadsHint")} onChange={setContractLeadTimes} />
      </Card>
      {problem ? (
        <p role="alert" className="text-sm text-danger">
          {t(`maintenance.settings.error.${problem}`)}
        </p>
      ) : (
        <ErrorNote error={update.error} />
      )}
      <Button type="submit" className="self-start" disabled={update.isPending}>
        {t("common.save")}
      </Button>
      <output className="text-sm">{update.isSuccess && !problem ? t("maintenance.settings.saved") : null}</output>
    </form>
  );
}

/** Ajustes del módulo (`/settings`, RF-MAN-54). La vivienda por defecto se elige en «Viviendas». */
export function MaintenanceSettingsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const settings = useMaintenanceSettings(household.id);
  return (
    <TabbedPage household={household} title={t("maintenance.settings.title")} testId="maintenance-settings-page">
      {mayDo(household, "maintenance.property.update") ? <Loaded query={settings}>{(data) => <SettingsForm household={household} settings={data} />}</Loaded> : <p className="text-sm text-muted">{t("maintenance.common.readOnly")}</p>}
    </TabbedPage>
  );
}
