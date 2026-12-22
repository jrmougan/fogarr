import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { NOTIFY_AFTER_MAX, NOTIFY_AFTER_MIN, orderedCareKinds, suggestedCareKinds, careTaskCreateInput, useCareTaskForm, WEEK_DAYS } from "@fogarr/module-pets/client/use-care-task-form";
import { useCreateCareTask, useUpdateCareTask } from "@fogarr/module-pets/client/use-care-tasks";
import { PET_CARE_ASSIGNMENTS, PET_ROTATION_MODES, type CareTask, type Pet } from "@fogarr/module-pets/domain/types";
import { MemberOrderField, toggled, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, SelectField, TextField } from "@/ui";
import { DateField, FormActions } from "./fields";
import { useEnumLabel, useFormat, useMemberName } from "./shared";
import { TimesField } from "./times-field";

type Form = ReturnType<typeof useCareTaskForm>;

/** Quién la hace (RF-MAS-101): siempre las mismas personas, por turnos o cualquiera. */
function AssignmentFields({ household, form }: { household: HouseholdView; form: Form }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { day } = useFormat(household);
  const memberName = useMemberName(household.id);
  const members = useMembers(household.id, { includeInactive: true });
  const { draft, set, turns } = form;
  // Quien ya salió solo se enseña si la rutina aún lo tiene.
  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || draft.assigneeMemberIds.includes(member.id) || draft.rotationMemberIds.includes(member.id));
  return (
    <Card title={t("pets.care.whoTitle")}>
      <SelectField
        label={t("pets.care.assignment")}
        value={draft.assignment}
        options={PET_CARE_ASSIGNMENTS.map((value) => ({ value, label: label("careAssignment", value) }))}
        onChange={(event) => set({ assignment: PET_CARE_ASSIGNMENTS.find((value) => value === event.target.value) ?? "ANYONE" })}
      />
      {draft.assignment !== "ANYONE" && members.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {draft.assignment !== "ANYONE" && members.isError ? (
        <>
          <p role="alert" className="text-sm text-danger">
            {t("core.reminders.form.membersError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void members.refetch()}>
            {t("common.retry")}
          </Button>
        </>
      ) : null}
      {draft.assignment === "FIXED" ? (
        <fieldset className="flex flex-col gap-2" data-testid="care-assignees">
          <legend className="mb-2 text-sm font-medium">{t("pets.care.assignees")}</legend>
          {people.map((member) => (
            <CheckboxField
              key={member.id}
              label={member.displayName}
              {...(member.status !== "ACTIVE" ? { description: t("core.reminders.form.notActive") } : member.hasAccount ? {} : { description: t("core.reminders.form.noAccount") })}
              checked={draft.assigneeMemberIds.includes(member.id)}
              onChange={(event) => set({ assigneeMemberIds: toggled(draft.assigneeMemberIds, member.id, event.target.checked) })}
            />
          ))}
        </fieldset>
      ) : null}
      {draft.assignment === "ROTATION" ? (
        <>
          <SelectField
            label={t("pets.care.rotationMode")}
            value={draft.rotationMode}
            options={PET_ROTATION_MODES.map((value) => ({ value, label: label("rotationMode", value) }))}
            onChange={(event) => set({ rotationMode: event.target.value === "WEEK" ? "WEEK" : "DAY" })}
          />
          <DateField label={t("core.reminders.form.rotationAnchor")} hint={t("pets.care.anchorHint")} value={draft.rotationAnchor} required onChange={(rotationAnchor) => set({ rotationAnchor })} />
          <MemberOrderField value={draft.rotationMemberIds} people={people} onChange={(rotationMemberIds) => set({ rotationMemberIds })} />
          {turns.length > 0 ? (
            <div className="text-sm" data-testid="turns-preview">
              <p className="font-medium">{t("pets.care.turnsPreview")}</p>
              <ul className="text-muted">
                {turns.map(({ date, memberId }) => (
                  <li key={date}>{t(draft.rotationMode === "WEEK" ? "pets.care.turnWeek" : "pets.care.turnDay", { date: day(date), name: memberId ? memberName(memberId) : t("pets.careAssignment.ANYONE") })}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

/** Alta y edición de una rutina (RF-MAS-100). */
export function CareTaskForm({ household, pets, petId, task, onSaved, onCancel }: { household: HouseholdView; pets: readonly Pet[]; petId?: string | undefined; task?: CareTask; onSaved(): void; onCancel(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  // La del enlace si sigue en casa y, si no, la única que haya.
  const initial = pets.find((pet) => pet.id === petId) ?? (pets.length === 1 ? pets[0] : undefined);
  const form = useCareTaskForm({ today, task, petId: initial?.id ?? null, kindLabel: (kind) => label("careTaskKind", kind) });
  const { draft, set } = form;
  const create = useCreateCareTask();
  const update = useUpdateCareTask();
  const mutation = task ? update : create;
  const [tried, setTried] = useState(false);
  const species = pets.filter((pet) => draft.petId === null || pet.id === draft.petId).map((pet) => pet.speciesKey);
  const formerPet = task?.petId && !pets.some((pet) => pet.id === task.petId) ? [{ value: task.petId, label: task.petName ?? t("pets.entity.pet") }] : [];

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (form.problem) return;
    if (!task) {
      create.mutate({ householdId: household.id, ...careTaskCreateInput(draft) }, { onSuccess: onSaved });
      return;
    }
    const changes = form.changes();
    if (Object.keys(changes).length === 0) onSaved();
    else update.mutate({ householdId: household.id, careTaskId: task.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="care-task-form">
      <Card>
        {task ? null : (
          <fieldset className="flex flex-wrap gap-2" data-testid="care-kinds">
            <legend className="mb-2 text-sm font-medium">{t("pets.care.ideas")}</legend>
            {suggestedCareKinds(species).map((kind) => (
              <Button key={kind} variant={draft.kind === kind ? "primary" : "secondary"} aria-pressed={draft.kind === kind} onClick={() => set({ kind })}>
                {label("careTaskKind", kind)}
              </Button>
            ))}
          </fieldset>
        )}
        <SelectField label={t("pets.care.kind")} value={draft.kind} options={orderedCareKinds(species).map((value) => ({ value, label: label("careTaskKind", value) }))} onChange={(event) => set({ kind: orderedCareKinds(species).find((value) => value === event.target.value) ?? "OTHER" })} />
        <TextField label={t("pets.care.title")} value={draft.title} maxLength={100} required onChange={(event) => set({ title: event.target.value })} />
        <SelectField
          label={t("pets.care.pet")}
          value={draft.petId ?? ""}
          options={[{ value: "", label: t("pets.care.allPets") }, ...formerPet, ...pets.map((pet) => ({ value: pet.id, label: pet.name }))]}
          onChange={(event) => set({ petId: event.target.value || null })}
        />
      </Card>
      <Card title={t("pets.care.whenTitle")}>
        <fieldset className="flex flex-col gap-2" data-testid="care-days">
          <legend className="mb-2 text-sm font-medium">{t("core.reminders.form.weekdays")}</legend>
          <div className="flex flex-wrap gap-2">
            {WEEK_DAYS.map((weekday) => (
              <CheckboxField
                key={weekday}
                label={t(`core.reminders.form.weekdayShort.${weekday}`)}
                aria-label={t(`core.reminders.form.weekday.${weekday}`)}
                checked={draft.daysOfWeek.includes(weekday)}
                onChange={(event) => set({ daysOfWeek: toggled(draft.daysOfWeek, weekday, event.target.checked) })}
              />
            ))}
          </div>
        </fieldset>
        <TimesField legend={t("pets.care.times")} hint={t("pets.care.timesHint")} form={form} />
      </Card>
      <AssignmentFields household={household} form={form} />
      <Card title={t("pets.care.noticesTitle")}>
        <p className="text-sm text-muted">{t("pets.care.noticesHint")}</p>
        <TextField label={t("pets.care.notifyAfter")} hint={t("pets.care.notifyAfterHint")} type="number" inputMode="numeric" min={NOTIFY_AFTER_MIN} max={NOTIFY_AFTER_MAX} step={1} value={draft.notifyAfter} onChange={(event) => set({ notifyAfter: event.target.value })} />
        <CheckboxField label={t("pets.care.showInCalendar")} description={t("pets.care.showInCalendarHint")} checked={draft.showInCalendar} onChange={(event) => set({ showInCalendar: event.target.checked })} />
      </Card>
      <FormActions problem={tried && form.problem ? t(`pets.care.problem.${form.problem}`, { min: NOTIFY_AFTER_MIN, max: NOTIFY_AFTER_MAX }) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
