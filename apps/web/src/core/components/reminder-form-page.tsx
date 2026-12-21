import { useId, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateReminder, useReminder, useUpdateReminder } from "@fogarr/core/client";
import type { Reminder } from "@fogarr/core/contract";
import {
  MANUAL_REMINDER_KIND,
  REMINDER_MAX_EVERY,
  REMINDER_MAX_LEAD_TIMES,
  REMINDER_MAX_OVERDUE_MINUTES,
  REMINDER_NOTES_MAX_LENGTH,
  REMINDER_TITLE_MAX_LENGTH,
} from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { errorStatus, errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, TextField } from "@/ui";
import {
  draftLeadTimes,
  draftToCreateInput,
  draftToUpdateInput,
  newReminderDraft,
  reminderDraftError,
  reminderToDraft,
  type ReminderDraft,
  type ReminderDraftError,
} from "./reminder-draft";
import { LeadTimesField, ReminderAssignFields, ReminderDueFields, ReminderMissedField, ReminderRepeatFields } from "./reminder-fields";

/** En lugar del formulario: por qué no se puede y cómo volver. */
function Unavailable({ message, onDone }: { message: string; onDone(): void }) {
  const t = useTranslations();
  return (
    <Card>
      <p className="text-sm" data-testid="reminder-form-unavailable">
        {message}
      </p>
      <Button variant="secondary" className="self-start" onClick={onDone}>
        {t("core.reminders.form.back")}
      </Button>
    </Card>
  );
}

/** Alta de un recordatorio manual (`/reminders/new`, RF-NUC-84). */
export function ReminderNewPage({ household, onDone }: { household: HouseholdView; onDone(): void }) {
  const t = useTranslations();
  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="reminder-new-page">
      <h1 className="text-xl font-bold">{t("core.reminders.form.newTitle")}</h1>
      {household.status === "ARCHIVED" ? <Unavailable message={t("core.reminders.archived")} onDone={onDone} /> : <ReminderForm household={household} onDone={onDone} />}
    </div>
  );
}

/** Edición (`/reminders/{reminderId}/edit`, RF-NUC-84): solo si el servidor dice que se puede. */
export function ReminderEditPage({ household, reminderId, onDone }: { household: HouseholdView; reminderId: string; onDone(): void }) {
  const t = useTranslations();
  const reminder = useReminder(household.id, reminderId);

  function content() {
    if (household.status === "ARCHIVED") return <Unavailable message={t("core.reminders.archived")} onDone={onDone} />;
    if (reminder.data) {
      if (reminder.data.canUpdate) return <ReminderForm household={household} reminder={reminder.data} onDone={onDone} />;
      return <Unavailable message={t(reminder.data.kind === MANUAL_REMINDER_KIND ? "core.reminders.form.notEditable" : "core.reminders.form.notManual")} onDone={onDone} />;
    }
    if (reminder.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
    if (errorStatus(reminder.error) === 404) return <Unavailable message={t("core.reminders.form.notFound")} onDone={onDone} />;
    return (
      <>
        <p role="alert" className="text-sm text-danger">
          {errorText(reminder.error) ?? t("core.server.unreachable")}
        </p>
        <Button variant="secondary" className="self-start" onClick={() => void reminder.refetch()}>
          {t("common.retry")}
        </Button>
      </>
    );
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="reminder-edit-page">
      <h1 className="text-xl font-bold">{t("core.reminders.form.editTitle")}</h1>
      {content()}
    </div>
  );
}

const ERROR_LIMITS: Partial<Record<ReminderDraftError, number>> = { every: REMINDER_MAX_EVERY, leads: REMINDER_MAX_LEAD_TIMES, overdue: REMINDER_MAX_OVERDUE_MINUTES };

function ReminderForm({ household, reminder, onDone }: { household: HouseholdView; reminder?: Reminder; onDone(): void }) {
  const t = useTranslations();
  const create = useCreateReminder();
  const update = useUpdateReminder();
  // El punto de partida no cambia aunque el recordatorio se vuelva a leer: lo que se envía es
  // la diferencia con lo que esta persona vio al abrir el formulario.
  const [original] = useState(() => (reminder ? reminderToDraft(reminder, household.timezone) : newReminderDraft(todayIn(household.timezone, new Date()))));
  const [draft, setDraft] = useState<ReminderDraft>(original);
  const [problem, setProblem] = useState<ReminderDraftError | null>(null);
  const notesId = useId();
  const set = (patch: Partial<ReminderDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  const mutation = reminder ? update : create;
  const repeats = draft.unit !== "";

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = reminderDraftError(draft);
    setProblem(found);
    if (found) return;
    if (!reminder) {
      create.mutate({ householdId: household.id, ...draftToCreateInput(draft, household.timezone) }, { onSuccess: onDone });
      return;
    }
    const changes = draftToUpdateInput(draft, original, household.timezone);
    if (Object.keys(changes).length === 0) onDone();
    else update.mutate({ householdId: household.id, reminderId: reminder.id, ...changes }, { onSuccess: onDone });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} data-testid="reminder-form">
      <Card>
        <TextField label={t("core.reminders.form.title")} value={draft.title} maxLength={REMINDER_TITLE_MAX_LENGTH} required onChange={(event) => set({ title: event.target.value })} />
        <ReminderDueFields draft={draft} set={set} timezone={household.timezone} />
      </Card>
      <Card>
        <ReminderRepeatFields draft={draft} set={set} />
      </Card>
      <Card>
        <fieldset className="flex flex-col gap-3" data-testid="reminder-routine">
          <legend className="mb-2 text-sm font-medium">{t("core.reminders.form.routine")}</legend>
          {repeats ? <ReminderMissedField draft={draft} set={set} /> : null}
          <CheckboxField
            label={t("core.reminders.form.showInCalendar")}
            description={t("core.reminders.form.showInCalendarHint")}
            checked={draft.showInCalendar}
            onChange={(event) => set({ showInCalendar: event.target.checked })}
          />
          {draft.allDay ? null : (
            <TextField
              label={t("core.reminders.form.overdue")}
              hint={t("core.reminders.form.overdueHint")}
              type="number"
              inputMode="numeric"
              min={1}
              max={REMINDER_MAX_OVERDUE_MINUTES}
              step={1}
              value={draft.overdueMinutes}
              onChange={(event) => set({ overdueMinutes: event.target.value })}
            />
          )}
        </fieldset>
      </Card>
      <Card>
        <LeadTimesField value={draftLeadTimes(draft)} saved={original.leadTimes} allDay={draft.allDay} onChange={(leadTimes) => set({ leadTimes })} />
      </Card>
      <Card>
        <ReminderAssignFields householdId={household.id} draft={draft} original={original} set={set} />
        <div className="flex flex-col gap-1">
          <label htmlFor={notesId} className="text-sm font-medium">
            {t("core.reminders.form.notes")}
          </label>
          <textarea
            id={notesId}
            rows={3}
            maxLength={REMINDER_NOTES_MAX_LENGTH}
            value={draft.notes}
            onChange={(event) => set({ notes: event.target.value })}
            className="w-full rounded-card border border-border bg-background px-3 py-2 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          />
        </div>
      </Card>
      {problem || mutation.isError ? (
        <p role="alert" className="text-sm text-danger" data-testid="reminder-form-error">
          {problem
            ? t(`core.reminders.form.error.${problem}`, { max: ERROR_LIMITS[problem] ?? 0 })
            : (errorText(mutation.error) ?? t("core.server.unreachable"))}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={mutation.isPending}>
          {t(reminder ? "core.reminders.form.save" : "core.reminders.form.create")}
        </Button>
        <Button variant="secondary" onClick={onDone} disabled={mutation.isPending}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}
