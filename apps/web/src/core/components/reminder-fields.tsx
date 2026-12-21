import { useId } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { REMINDER_ANCHORS, REMINDER_MAX_EVERY, REMINDER_MAX_LEAD_TIMES, REMINDER_UNITS } from "@fogarr/core/kernel";
import { ROTATION_MODES } from "@fogarr/core/lib/rotation";
import { Button, CheckboxField, Icon, SelectField, TextField } from "@/ui";
import { leadTimeLabel, leadTimeOptions, rotationAnchorOf, WEEKDAYS, type ReminderDraft } from "./reminder-draft";

// Piezas del formulario de un recordatorio (RF-NUC-84, RF-NUC-168 h y RF-NUC-169): las usan el
// de los manuales y los módulos cuyas rutinas o tareas se repiten, avisan o van por turnos.

type SetDraft = (patch: Partial<ReminderDraft>) => void;

export const toggled = <T,>(values: readonly T[], value: T, on: boolean): T[] => (on ? [...values, value] : values.filter((item) => item !== value));

/** `values` con el elemento de `index` movido una posición (`-1` arriba, `1` abajo). */
function moved<T>(values: readonly T[], index: number, step: -1 | 1): T[] {
  const target = index + step;
  if (target < 0 || target >= values.length) return [...values];
  const copy = [...values];
  [copy[index], copy[target]] = [copy[target] as T, copy[index] as T];
  return copy;
}

export interface ReminderPerson {
  id: string;
  displayName: string;
  status: string;
  hasAccount: boolean;
}

/** Miembros en orden: añadir, quitar, subir y bajar; sin repetir (RF-NUC-168 a). */
export function MemberOrderField({ value: chosen, people, onChange }: { value: readonly string[]; people: readonly ReminderPerson[]; onChange(memberIds: string[]): void }) {
  const t = useTranslations();
  const listId = useId();
  const nameOf = (memberId: string) => people.find((person) => person.id === memberId)?.displayName ?? t("core.reminders.formerMember");
  const addable = people.filter((person) => person.status === "ACTIVE" && !chosen.includes(person.id));
  return (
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
              <Button variant="ghost" disabled={index === 0} onClick={() => onChange(moved(chosen, index, -1))} aria-label={t("core.reminders.form.rotationUp", { name })} title={t("core.reminders.form.rotationUp", { name })}>
                <Icon name="ArrowUp" />
              </Button>
              <Button
                variant="ghost"
                disabled={index === chosen.length - 1}
                onClick={() => onChange(moved(chosen, index, 1))}
                aria-label={t("core.reminders.form.rotationDown", { name })}
                title={t("core.reminders.form.rotationDown", { name })}
              >
                <Icon name="ArrowDown" />
              </Button>
              <Button
                variant="ghost"
                onClick={() => onChange(chosen.filter((item) => item !== memberId))}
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
            if (memberId && !chosen.includes(memberId)) onChange([...chosen, memberId]);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Turno (RF-NUC-168 a y h): modo, miembros en orden (añadir, quitar, subir y bajar; sin repetir)
 * y, en «Por día» y «Por semana», la fecha desde la que se cuenta.
 */
function RotationFields({ draft, people, set }: { draft: ReminderDraft; people: readonly ReminderPerson[]; set: SetDraft }) {
  const t = useTranslations();
  const { rotationMemberIds: chosen, rotationMode: mode } = draft;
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
      <MemberOrderField value={chosen} people={people} onChange={(rotationMemberIds) => set({ rotationMemberIds })} />
    </div>
  );
}

/** Cuándo: el día y, si no es de todo el día, la hora del hogar. */
export function ReminderDueFields({ draft, set, timezone }: { draft: ReminderDraft; set: SetDraft; timezone: string }) {
  const t = useTranslations();
  return (
    <>
      <CheckboxField label={t("core.reminders.form.allDay")} checked={draft.allDay} onChange={(event) => set({ allDay: event.target.checked })} />
      <TextField label={t("core.reminders.form.date")} type="date" value={draft.date} required onChange={(event) => set({ date: event.target.value })} />
      {draft.allDay ? null : (
        <TextField
          label={t("core.reminders.form.time")}
          hint={t("core.reminders.form.timeHint", { zone: timezone.replaceAll("_", " ") })}
          type="time"
          value={draft.time}
          required
          onChange={(event) => set({ time: event.target.value })}
        />
      )}
    </>
  );
}

/** Repetición, desde cuándo se cuenta, días de la semana y fin. Con `required`, no se ofrece «No se repite». */
export function ReminderRepeatFields({ draft, set, required = false }: { draft: ReminderDraft; set: SetDraft; required?: boolean }) {
  const t = useTranslations();
  const { unit, anchor } = draft;
  return (
    <>
      <SelectField
        label={t("core.reminders.form.repeat")}
        value={unit}
        options={[...(required ? [] : [{ value: "", label: t("core.reminders.form.repeatNone") }]), ...REMINDER_UNITS.map((value) => ({ value, label: t(`core.reminders.form.repeat${value}`) }))]}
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
    </>
  );
}

/** Qué pasa si nadie lo marca (RF-NUC-169 c). Solo si se repite. */
export function ReminderMissedField({ draft, set }: { draft: ReminderDraft; set: SetDraft }) {
  const t = useTranslations();
  return (
    <SelectField
      label={t("core.reminders.form.missed")}
      hint={t(`core.reminders.form.missed${draft.missedPolicy}Hint`)}
      value={draft.missedPolicy}
      options={(["KEEP", "SKIP"] as const).map((value) => ({ value, label: t(`core.reminders.form.missed${value}`) }))}
      onChange={(event) => set({ missedPolicy: event.target.value === "SKIP" ? "SKIP" : "KEEP" })}
    />
  );
}

/** Antelaciones de los avisos: las habituales y las que ya tenía (`saved`). */
export function LeadTimesField({
  value,
  saved,
  allDay = true,
  legend,
  hint,
  onChange,
}: {
  value: readonly number[];
  saved: readonly number[];
  allDay?: boolean;
  legend?: string;
  hint?: string;
  onChange(leadTimes: number[]): void;
}) {
  const t = useTranslations();
  return (
    <fieldset className="flex flex-col gap-2" data-testid="reminder-leads">
      <legend className="mb-2 text-sm font-medium">{legend ?? t("core.reminders.form.leads")}</legend>
      <p className="text-sm text-muted">{hint ?? t("core.reminders.form.leadsHint", { max: REMINDER_MAX_LEAD_TIMES })}</p>
      {leadTimeOptions(allDay, saved).map((minutes) => {
        const { key, count } = leadTimeLabel(minutes);
        const checked = value.includes(minutes);
        return (
          <CheckboxField
            key={minutes}
            label={t(`core.reminders.form.${key}`, { count })}
            checked={checked}
            disabled={!checked && value.length >= REMINDER_MAX_LEAD_TIMES}
            onChange={(event) => onChange(toggled(value, minutes, event.target.checked))}
          />
        );
      })}
    </fieldset>
  );
}

/** Quién lo hace: miembros fijos o, si se repite, por turnos. Quien ya salió solo se enseña si estaba en `original`. */
export function ReminderAssignFields({ householdId, draft, original, set }: { householdId: string; draft: ReminderDraft; original: ReminderDraft; set: SetDraft }) {
  const t = useTranslations();
  const members = useMembers(householdId, { includeInactive: true });
  const repeats = draft.unit !== "";
  const byTurns = repeats && draft.assignMode === "rotation";
  const kept = (memberId: string) => original.assigneeMemberIds.includes(memberId) || original.rotationMemberIds.includes(memberId);
  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || kept(member.id));
  return (
    <>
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
    </>
  );
}
