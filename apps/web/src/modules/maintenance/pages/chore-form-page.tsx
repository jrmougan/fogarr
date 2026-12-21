import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { REMINDER_MAX_EVERY, REMINDER_MAX_LEAD_TIMES } from "@fogarr/core/kernel";
import { useChore, useCreateChore, useRemoveChore, useUpdateChore } from "@fogarr/module-maintenance/client/use-chores";
import type { Chore } from "@fogarr/module-maintenance/contract";
import { CHORE_PRESETS } from "@fogarr/module-maintenance/domain/chores";
import {
  LeadTimesField,
  ReminderAssignFields,
  reminderDraftError,
  ReminderDueFields,
  ReminderMissedField,
  ReminderRepeatFields,
  reminderToDraft,
  ReminderRow,
  TextAreaField,
  useToday,
  type ReminderDraft,
  type ReminderDraftError,
} from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, ConfirmDialog, Icon, TextField } from "@/ui";
import { applyPreset, choreCreateInput, choreUpdateInput, newChoreDraft } from "../components/chore-draft";
import { FormActions } from "../components/form-actions";
import { ChildPage, ReadOnlyNote } from "../components/page";
import { ErrorNote, Loaded, mayDo, useMemberName } from "../components/shared";
import { useChoreActions } from "../components/use-chore-actions";
import { LastDone } from "./chore-list-page";

const LIMITS: Partial<Record<ReminderDraftError, number>> = { every: REMINDER_MAX_EVERY, leads: REMINDER_MAX_LEAD_TIMES };

function ChoreForm({ household, chore, onDone }: { household: HouseholdView; chore?: Chore; onDone(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const create = useCreateChore();
  const update = useUpdateChore();
  const [original] = useState(() => (chore ? reminderToDraft(chore.reminder, household.timezone) : newChoreDraft(today)));
  const [draft, setDraft] = useState<ReminderDraft>(original);
  const [problem, setProblem] = useState<ReminderDraftError | null>(null);
  const mutation = chore ? update : create;
  const set = (patch: Partial<ReminderDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = reminderDraftError(draft);
    setProblem(found);
    if (found) return;
    if (chore) {
      const changes = choreUpdateInput(draft, original, household.timezone);
      if (Object.keys(changes).length === 0) onDone();
      else update.mutate({ householdId: household.id, choreId: chore.id, ...changes }, { onSuccess: onDone });
      return;
    }
    const input = choreCreateInput(draft, household.timezone);
    if (input) create.mutate({ householdId: household.id, ...input }, { onSuccess: onDone });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="chore-form">
      {chore ? null : (
        <fieldset className="flex flex-wrap gap-2" data-testid="chore-presets">
          <legend className="mb-2 text-sm font-medium">{t("maintenance.chores.ideas")}</legend>
          {CHORE_PRESETS.map((preset) => (
            <Button key={preset.key} variant="secondary" onClick={() => set(applyPreset(draft, preset, t(`maintenance.chorePreset.${preset.key}`)))}>
              <Icon name={preset.icon} />
              {t(`maintenance.chorePreset.${preset.key}`)}
            </Button>
          ))}
        </fieldset>
      )}
      <Card>
        <TextField label={t("maintenance.form.title")} value={draft.title} maxLength={120} required onChange={(event) => set({ title: event.target.value })} />
        <ReminderDueFields draft={draft} set={set} timezone={household.timezone} />
      </Card>
      <Card>
        <ReminderRepeatFields draft={draft} set={set} required />
        <ReminderMissedField draft={draft} set={set} />
        <CheckboxField label={t("core.reminders.form.showInCalendar")} description={t("maintenance.chores.calendarHint")} checked={draft.showInCalendar} onChange={(event) => set({ showInCalendar: event.target.checked })} />
      </Card>
      <Card>
        <ReminderAssignFields householdId={household.id} draft={draft} original={original} set={set} />
      </Card>
      <Card>
        <LeadTimesField value={draft.leadTimes} saved={original.leadTimes} allDay={draft.allDay} onChange={(leadTimes) => set({ leadTimes })} />
        <TextAreaField label={t("maintenance.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => set({ notes: event.target.value })} />
      </Card>
      <FormActions problem={problem ? t(`core.reminders.form.error.${problem}`, { max: LIMITS[problem] ?? 0 }) : null} error={mutation.error} pending={mutation.isPending} onCancel={onDone} />
    </form>
  );
}

/** Alta de una tarea del hogar (`/chores/new`, RF-MAN-61). */
export function ChoreNewPage({ household, onDone }: { household: HouseholdView; onDone(): void }) {
  const t = useTranslations();
  return (
    <ChildPage household={household} parent="chores" title={t("maintenance.chores.new")} testId="chore-new-page">
      {mayDo(household, "maintenance.chore.manage") ? (
        <ChoreForm household={household} onDone={onDone} />
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </ChildPage>
  );
}

function ChoreDetail({ household, chore, onDone }: { household: HouseholdView; chore: Chore; onDone(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  const actions = useChoreActions(household);
  const remove = useRemoveChore();
  const [removing, setRemoving] = useState(false);
  const writable = household.status !== "ARCHIVED" && chore.canUpdate;
  return (
    <>
      {actions.run.feedback}
      <ul>
        <ReminderRow reminder={chore.reminder} household={household} today={today} memberName={memberName} actions={actions} />
      </ul>
      <LastDone chore={chore} memberName={memberName} />
      {writable ? (
        <>
          <h2 className="text-base font-semibold">{t("maintenance.common.edit")}</h2>
          {/* Al cerrarse la ocurrencia, la fecha es otra: el borrador vuelve a salir de ella. */}
          <ChoreForm key={chore.reminder.id} household={household} chore={chore} onDone={onDone} />
          <Button variant="danger" className="self-start" onClick={() => setRemoving(true)} data-testid="chore-remove">
            {t("maintenance.chores.remove")}
          </Button>
        </>
      ) : null}
      <ConfirmDialog
        open={removing}
        title={t("maintenance.chores.removeTitle", { title: chore.reminder.title })}
        confirmLabel={t("maintenance.chores.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setRemoving(false)}
        onConfirm={() => remove.mutate({ householdId: household.id, choreId: chore.id }, { onSuccess: onDone })}
      >
        <p>{t("maintenance.chores.removeBody")}</p>
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </>
  );
}

/** Una tarea del hogar (`/chores/{choreId}`): marcarla, editarla o quitarla. */
export function ChoreEditPage({ household, choreId, onDone }: { household: HouseholdView; choreId: string; onDone(): void }) {
  const t = useTranslations();
  const chore = useChore(household.id, choreId);
  return (
    <ChildPage household={household} parent="chores" title={chore.data?.reminder.title ?? t("maintenance.nav.chores")} testId="chore-page">
      <Loaded query={chore} notFound={t("maintenance.chores.missing")}>
        {(data) => <ChoreDetail household={household} chore={data} onDone={onDone} />}
      </Loaded>
    </ChildPage>
  );
}
