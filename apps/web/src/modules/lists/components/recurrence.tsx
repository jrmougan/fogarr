import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { toPlainTime, type PlainDate } from "@fogarr/core/lib/dates";
import { useRemoveRecurrence, useSetRecurrence, useTemplates } from "@fogarr/module-lists/client/use-organize";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { nextRunWhenSaved, RECURRENCE_TIME } from "@fogarr/module-lists/domain/recurrence";
import { RECURRENCE_EVERY_MAX, RECURRENCE_MODES, RECURRENCE_UNITS, type List, type Recurrence, type RecurrenceMode, type RecurrenceUnit } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import { formatReminderDay } from "@/core/components";
import { Button, ConfirmDialog, Icon, RadioGroupField, SelectField, SwitchField, TextField } from "@/ui";
import { NoTemplates, TemplateSelect } from "./template-dialogs";

const known = <T extends string>(values: readonly T[], value: string | undefined): T | undefined => values.find((candidate) => candidate === value);

/** Su plantilla se ha borrado: está en pausa hasta que se elija otra (RF-LIS-22 CA5). */
const lostTemplate = (recurrence: Recurrence) => recurrence.mode === "APPEND_TEMPLATE" && recurrence.templateId === null;

/** La regla de repetición de una lista (RF-LIS-22), a la vista de todos los que ven la lista. */
export function RecurrenceLine({ householdId, recurrence, onChoose }: { householdId: string; recurrence: Recurrence; onChoose?: (() => void) | undefined }) {
  const t = useTranslations();
  const locale = useLocale();
  const templates = useTemplates(householdId, { enabled: recurrence.mode === "APPEND_TEMPLATE" && recurrence.templateId !== null });
  const unit = known(RECURRENCE_UNITS, recurrence.unit);
  const mode = known(RECURRENCE_MODES, recurrence.mode);
  const name = templates.data?.items.find((template) => template.id === recurrence.templateId)?.name;

  function rule(): string {
    if (!unit || !mode) return t("lists.recurrence.ruleUnknown");
    const every = t(`lists.recurrence.every${unit}`, { count: recurrence.every });
    if (mode === "RESET") return t("lists.recurrence.ruleRESET", { every });
    return name ? t("lists.recurrence.ruleAPPEND_TEMPLATE", { name, every }) : t("lists.recurrence.ruleAppendUnnamed", { every });
  }

  return (
    <div className="flex items-start gap-2 text-sm" data-testid="recurrence-line">
      <Icon name={lostTemplate(recurrence) ? "TriangleAlert" : "Repeat"} size={16} className="mt-0.5 shrink-0 text-muted" />
      {lostTemplate(recurrence) ? (
        <div className="flex min-w-0 flex-col items-start">
          <p>{t("lists.recurrence.templateGone")}</p>
          {onChoose ? (
            <button type="button" onClick={onChoose} className="min-h-11 min-w-11 text-left font-semibold text-primary underline">
              {t("lists.recurrence.chooseAnother")}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="min-w-0 text-muted">
          {rule()} {recurrence.isPaused ? t("lists.recurrence.rulePaused") : t("lists.recurrence.next", { date: formatReminderDay(recurrence.nextRunDate, locale), time: RECURRENCE_TIME })}
        </p>
      )}
    </div>
  );
}

/** «Repetir» (RF-LIS-22): qué se hace, cada cuánto y desde cuándo; también pausar, reanudar y quitar. */
export function RecurrenceDialog({
  householdId,
  timeZone,
  today,
  list,
  recurrence,
  onClose,
  onDone,
}: {
  householdId: string;
  timeZone: string;
  /** «Hoy» en la zona del hogar. */
  today: PlainDate;
  list: List;
  recurrence: Recurrence | null;
  onClose(): void;
  onDone(message: string): void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const set = useSetRecurrence(householdId, list.id);
  const remove = useRemoveRecurrence(householdId, list.id);
  const [mode, setMode] = useState<RecurrenceMode>(() => known(RECURRENCE_MODES, recurrence?.mode) ?? (capabilitiesOf(list.type).cleanups.includes("reset") ? "RESET" : "APPEND_TEMPLATE"));
  const [everyText, setEveryText] = useState(String(recurrence?.every ?? 1));
  const [unit, setUnit] = useState<RecurrenceUnit>(() => known(RECURRENCE_UNITS, recurrence?.unit) ?? "WEEK");
  const [anchorDate, setAnchorDate] = useState(recurrence?.anchorDate ?? today);
  // Al perder su plantilla el servidor la pausó: elegir otra la pone en marcha.
  const [isPaused, setIsPaused] = useState(recurrence !== null && recurrence.isPaused && !lostTemplate(recurrence));
  const [chosen, setChosen] = useState(recurrence?.templateId ?? "");
  const templates = useTemplates(householdId, { enabled: mode === "APPEND_TEMPLATE" });
  const options = (templates.data?.items ?? []).filter((template) => template.type === list.type);
  const templateId = options.some((template) => template.id === chosen) ? chosen : "";
  const every = /^\d{1,2}$/.test(everyText.trim()) ? Number(everyText) : 0;
  const everyInvalid = every < 1 || every > RECURRENCE_EVERY_MAX;
  const [time] = useState(() => toPlainTime(new Date(), timeZone));
  const pending = set.isPending || remove.isPending;
  const incomplete = everyInvalid || anchorDate === "" || (mode === "APPEND_TEMPLATE" && templateId === "");
  const next = everyInvalid || anchorDate === "" ? null : nextRunWhenSaved({ unit, every, anchorDate }, today, time);
  const error = set.error ?? remove.error;

  return (
    <ConfirmDialog
      open
      title={t("lists.recurrence.title", { name: list.name })}
      confirmLabel={t("lists.recurrence.save")}
      cancelLabel={t("lists.form.cancel")}
      pending={pending}
      confirmDisabled={incomplete}
      onCancel={onClose}
      onConfirm={() => {
        remove.reset();
        set.mutate({ mode, templateId: mode === "APPEND_TEMPLATE" ? templateId : null, unit, every, anchorDate, isPaused }, { onSuccess: () => onDone(t("lists.recurrence.saved")) });
      }}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="recurrence-dialog">
        <RadioGroupField<RecurrenceMode>
          legend={t("lists.recurrence.mode")}
          name="recurrence-mode"
          value={mode}
          options={[
            { value: "RESET", label: t("lists.recurrence.RESET"), description: t("lists.recurrence.resetHint") },
            { value: "APPEND_TEMPLATE", label: t("lists.recurrence.APPEND_TEMPLATE"), description: t("lists.recurrence.appendHint") },
          ]}
          onChange={setMode}
        />
        {mode === "APPEND_TEMPLATE" && templates.isSuccess ? options.length > 0 ? <TemplateSelect value={templateId} options={options} onChange={setChosen} /> : <NoTemplates householdId={householdId} type={list.type} /> : null}
        {mode === "APPEND_TEMPLATE" && templates.isError ? (
          <p role="alert" className="text-danger">
            {failureText(templates.error, t)}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <TextField
            label={t("lists.recurrence.every")}
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            value={everyText}
            error={everyInvalid ? t("lists.recurrence.everyInvalid", { max: RECURRENCE_EVERY_MAX }) : undefined}
            onChange={(event) => setEveryText(event.target.value)}
          />
          <SelectField
            label={t("lists.recurrence.unit")}
            value={unit}
            options={RECURRENCE_UNITS.map((value) => ({ value, label: t(`lists.recurrence.unit${value}`, { count: everyInvalid ? 1 : every }) }))}
            onChange={(event) => setUnit(known(RECURRENCE_UNITS, event.target.value) ?? "WEEK")}
          />
        </div>
        <TextField label={t("lists.recurrence.anchor")} type="date" max="9999-12-31" required value={anchorDate} onChange={(event) => setAnchorDate(event.target.value)} />
        {recurrence ? <SwitchField label={t("lists.recurrence.paused")} description={t("lists.recurrence.pausedHint")} checked={isPaused} onChange={(event) => setIsPaused(event.target.checked)} /> : null}
        {next !== null && !isPaused ? (
          <output className="block text-sm" data-testid="recurrence-next">
            {t("lists.recurrence.next", { date: formatReminderDay(next, locale), time: RECURRENCE_TIME })}
          </output>
        ) : null}
        {error ? (
          <p role="alert" className="text-danger">
            {failureText(error, t)}
          </p>
        ) : null}
        {recurrence ? (
          <Button
            variant="secondary"
            className="self-start"
            disabled={pending}
            onClick={() => {
              set.reset();
              remove.mutate(undefined, { onSuccess: () => onDone(t("lists.recurrence.removed")) });
            }}
          >
            {t("lists.recurrence.remove")}
          </Button>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
