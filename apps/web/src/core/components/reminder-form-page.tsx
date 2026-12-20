import { useId, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateReminder, useMembers, useReminder, useUpdateReminder } from "@fogarr/core/client";
import type { Reminder } from "@fogarr/core/contract";
import {
  MANUAL_REMINDER_KIND,
  REMINDER_ANCHORS,
  REMINDER_MAX_EVERY,
  REMINDER_MAX_LEAD_TIMES,
  REMINDER_MAX_OVERDUE_MINUTES,
  REMINDER_NOTES_MAX_LENGTH,
  REMINDER_TITLE_MAX_LENGTH,
  REMINDER_UNITS,
} from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { ROTATION_MODES } from "@fogarr/core/lib/rotation";
import { errorStatus, errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, Icon, SelectField, TextField } from "@/ui";
import {
  draftLeadTimes,
  draftToCreateInput,
  draftToUpdateInput,
  leadTimeLabel,
  leadTimeOptions,
  newReminderDraft,
  reminderDraftError,
  reminderToDraft,
  rotationAnchorOf,
  WEEKDAYS,
  type ReminderDraft,
  type ReminderDraftError,
} from "./reminder-draft";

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

const toggled = <T,>(values: readonly T[], value: T, on: boolean): T[] => (on ? [...values, value] : values.filter((item) => item !== value));

/** `values` con el elemento de `index` movido una posición (`-1` arriba, `1` abajo). */
function moved<T>(values: readonly T[], index: number, step: -1 | 1): T[] {
  const target = index + step;
  if (target < 0 || target >= values.length) return [...values];
  const copy = [...values];
  [copy[index], copy[target]] = [copy[target] as T, copy[index] as T];
  return copy;
}

const ERROR_LIMITS: Partial<Record<ReminderDraftError, number>> = { every: REMINDER_MAX_EVERY, leads: REMINDER_MAX_LEAD_TIMES, overdue: REMINDER_MAX_OVERDUE_MINUTES };

interface Person {
  id: string;
  displayName: string;
  status: string;
  hasAccount: boolean;
}

/**
 * Turno (RF-NUC-168 a y h): modo, miembros en orden (añadir, quitar, subir y bajar; sin repetir)
 * y, en «Por día» y «Por semana», la fecha desde la que se cuenta.
 */
function RotationFields({ draft, people, set }: { draft: ReminderDraft; people: readonly Person[]; set(patch: Partial<ReminderDraft>): void }) {
  const t = useTranslations();
  const listId = useId();
  const { rotationMemberIds: chosen, rotationMode: mode } = draft;
  const nameOf = (memberId: string) => people.find((person) => person.id === memberId)?.displayName ?? t("core.reminders.formerMember");
  const addable = people.filter((person) => person.status === "ACTIVE" && !chosen.includes(person.id));
  return (
    <div className="flex flex-col gap-3" data-testid="reminder-rotation">
      <SelectField
        label={t("core.reminders.form.rotationMode")}
        hint={t(`core.reminders.form.rotationMode${mode}Hint`)}
        value={mode}
        options={ROTATION_MODES.map((value) => ({ value, label: t(`core.reminders.form.rotationMode${value}`) }))}
        onChange={(event) => set({ rotationMode: ROTATION_MODES.find((value) => value === event.target.value) ?? "OCCURRENCE" })}
      />
      {mode === "OCCURRENCE" ? null : (
        <TextField
          label={t("core.reminders.form.rotationAnchor")}
          hint={t("core.reminders.form.rotationAnchorHint")}
          type="date"
          value={rotationAnchorOf(draft)}
          required
          onChange={(event) => set({ rotationAnchor: event.target.value })}
        />
      )}
      <div className="flex flex-col gap-2">
        <p id={listId} className="text-sm font-medium">
          {t("core.reminders.form.rotationOrder")}
        </p>
        {chosen.length === 0 ? <p className="text-sm text-muted">{t("core.reminders.form.rotationEmpty")}</p> : null}
        <ol aria-labelledby={listId} className="flex flex-col gap-2" data-testid="reminder-rotation-members">
          {chosen.map((memberId, index) => {
            const name = nameOf(memberId);
            return (
              <li key={memberId} className="flex items-center gap-2 rounded-card border border-border p-2" data-member={name}>
                <span className="min-w-0 flex-1 text-sm">{t("core.reminders.form.rotationPosition", { position: index + 1, name })}</span>
                <Button variant="ghost" disabled={index === 0} onClick={() => set({ rotationMemberIds: moved(chosen, index, -1) })} aria-label={t("core.reminders.form.rotationUp", { name })} title={t("core.reminders.form.rotationUp", { name })}>
                  <Icon name="ArrowUp" />
                </Button>
                <Button
                  variant="ghost"
                  disabled={index === chosen.length - 1}
                  onClick={() => set({ rotationMemberIds: moved(chosen, index, 1) })}
                  aria-label={t("core.reminders.form.rotationDown", { name })}
                  title={t("core.reminders.form.rotationDown", { name })}
                >
                  <Icon name="ArrowDown" />
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => set({ rotationMemberIds: chosen.filter((item) => item !== memberId) })}
                  aria-label={t("core.reminders.form.rotationRemove", { name })}
                  title={t("core.reminders.form.rotationRemove", { name })}
                >
                  <Icon name="X" />
                </Button>
              </li>
            );
          })}
        </ol>
        {addable.length > 0 ? (
          <SelectField
            label={t("core.reminders.form.rotationAdd")}
            value=""
            options={[
              { value: "", label: t("core.reminders.form.rotationAddPlaceholder") },
              ...addable.map((person) => ({ value: person.id, label: person.hasAccount ? person.displayName : t("core.reminders.form.rotationNoAccount", { name: person.displayName }) })),
            ]}
            onChange={(event) => {
              const memberId = event.target.value;
              if (memberId && !chosen.includes(memberId)) set({ rotationMemberIds: [...chosen, memberId] });
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function ReminderForm({ household, reminder, onDone }: { household: HouseholdView; reminder?: Reminder; onDone(): void }) {
  const t = useTranslations();
  const create = useCreateReminder();
  const update = useUpdateReminder();
  const members = useMembers(household.id, { includeInactive: true });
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
  const { unit, anchor } = draft;
  const repeats = unit !== "";
  const byTurns = repeats && draft.assignMode === "rotation";
  const leads = draftLeadTimes(draft);
  const inactiveKept = (memberId: string) => original.assigneeMemberIds.includes(memberId) || original.rotationMemberIds.includes(memberId);
  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || inactiveKept(member.id));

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
        <CheckboxField label={t("core.reminders.form.allDay")} checked={draft.allDay} onChange={(event) => set({ allDay: event.target.checked })} />
        <TextField label={t("core.reminders.form.date")} type="date" value={draft.date} required onChange={(event) => set({ date: event.target.value })} />
        {draft.allDay ? null : (
          <TextField
            label={t("core.reminders.form.time")}
            hint={t("core.reminders.form.timeHint", { zone: household.timezone.replaceAll("_", " ") })}
            type="time"
            value={draft.time}
            required
            onChange={(event) => set({ time: event.target.value })}
          />
        )}
      </Card>
      <Card>
        <SelectField
          label={t("core.reminders.form.repeat")}
          value={unit}
          options={[{ value: "", label: t("core.reminders.form.repeatNone") }, ...REMINDER_UNITS.map((value) => ({ value, label: t(`core.reminders.form.repeat${value}`) }))]}
          onChange={(event) => set({ unit: REMINDER_UNITS.find((value) => value === event.target.value) ?? "" })}
        />
        {unit === "" ? null : (
          <>
            <TextField
              label={t(`core.reminders.form.every${unit}`)}
              type="number"
              inputMode="numeric"
              min={1}
              max={REMINDER_MAX_EVERY}
              step={1}
              value={draft.every}
              required
              onChange={(event) => set({ every: event.target.value })}
            />
            <SelectField
              label={t("core.reminders.form.anchor")}
              hint={t(`core.reminders.form.anchor${anchor}Hint`)}
              value={anchor}
              options={REMINDER_ANCHORS.map((value) => ({ value, label: t(`core.reminders.form.anchor${value}`) }))}
              onChange={(event) => set({ anchor: event.target.value === "COMPLETION" ? "COMPLETION" : "DUE" })}
            />
            {unit === "WEEK" ? (
              <fieldset className="flex flex-col gap-2" data-testid="reminder-weekdays">
                <legend className="mb-2 text-sm font-medium">{t("core.reminders.form.weekdays")}</legend>
                <p className="text-sm text-muted">{t("core.reminders.form.weekdaysHint")}</p>
                <div className="flex flex-wrap gap-2">
                  {WEEKDAYS.map((day) => (
                    <CheckboxField
                      key={day}
                      label={t(`core.reminders.form.weekdayShort.${day}`)}
                      aria-label={t(`core.reminders.form.weekday.${day}`)}
                      checked={draft.weekdays.includes(day)}
                      onChange={(event) => set({ weekdays: toggled(draft.weekdays, day, event.target.checked) })}
                    />
                  ))}
                </div>
              </fieldset>
            ) : null}
            <TextField label={t("core.reminders.form.until")} type="date" min={draft.date} value={draft.until} onChange={(event) => set({ until: event.target.value })} />
          </>
        )}
      </Card>
      <Card>
        <fieldset className="flex flex-col gap-3" data-testid="reminder-routine">
          <legend className="mb-2 text-sm font-medium">{t("core.reminders.form.routine")}</legend>
          {repeats ? (
            <SelectField
              label={t("core.reminders.form.missed")}
              hint={t(`core.reminders.form.missed${draft.missedPolicy}Hint`)}
              value={draft.missedPolicy}
              options={(["KEEP", "SKIP"] as const).map((value) => ({ value, label: t(`core.reminders.form.missed${value}`) }))}
              onChange={(event) => set({ missedPolicy: event.target.value === "SKIP" ? "SKIP" : "KEEP" })}
            />
          ) : null}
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
        <fieldset className="flex flex-col gap-2" data-testid="reminder-leads">
          <legend className="mb-2 text-sm font-medium">{t("core.reminders.form.leads")}</legend>
          <p className="text-sm text-muted">{t("core.reminders.form.leadsHint", { max: REMINDER_MAX_LEAD_TIMES })}</p>
          {leadTimeOptions(draft.allDay, original.leadTimes).map((minutes) => {
            const { key, count } = leadTimeLabel(minutes);
            const checked = leads.includes(minutes);
            return (
              <CheckboxField
                key={minutes}
                label={t(`core.reminders.form.${key}`, { count })}
                checked={checked}
                disabled={!checked && leads.length >= REMINDER_MAX_LEAD_TIMES}
                onChange={(event) => set({ leadTimes: toggled(draft.leadTimes, minutes, event.target.checked) })}
              />
            );
          })}
        </fieldset>
      </Card>
      <Card>
        {repeats ? (
          <SelectField
            label={t("core.reminders.form.assign.label")}
            value={draft.assignMode}
            options={(["fixed", "rotation"] as const).map((value) => ({ value, label: t(`core.reminders.form.assign.${value}`) }))}
            onChange={(event) => set({ assignMode: event.target.value === "rotation" ? "rotation" : "fixed" })}
            data-testid="reminder-assign-mode"
          />
        ) : null}
        <fieldset className="flex flex-col gap-2" data-testid="reminder-assignees">
          <legend className="mb-2 text-sm font-medium">{t(byTurns ? "core.reminders.form.rotation" : "core.reminders.form.assignees")}</legend>
          {byTurns ? null : <p className="text-sm text-muted">{t("core.reminders.form.assigneesHint")}</p>}
          {members.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
          {members.isError ? (
            <>
              <p role="alert" className="text-sm text-danger">
                {t("core.reminders.form.membersError")}
              </p>
              <Button variant="secondary" className="self-start" onClick={() => void members.refetch()}>
                {t("common.retry")}
              </Button>
            </>
          ) : null}
          {byTurns && members.isSuccess ? <RotationFields draft={draft} people={people} set={set} /> : null}
          {byTurns ? null : people.map((member) => {
            const note = member.status !== "ACTIVE" ? "notActive" : member.hasAccount ? null : "noAccount";
            return (
              <CheckboxField
                key={member.id}
                label={member.displayName}
                {...(note ? { description: t(`core.reminders.form.${note}`) } : {})}
                checked={draft.assigneeMemberIds.includes(member.id)}
                onChange={(event) => set({ assigneeMemberIds: toggled(draft.assigneeMemberIds, member.id, event.target.checked) })}
              />
            );
          })}
        </fieldset>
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
