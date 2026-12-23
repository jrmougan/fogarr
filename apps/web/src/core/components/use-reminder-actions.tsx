import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useCompleteReminder, useRemoveReminder, useSkipReminder, useSnoozeReminder } from "@fogarr/core/client";
import type { Reminder, ReminderClosed } from "@fogarr/core/contract";
import { addToPlainDate, isPlainDate, todayIn, toPlainDate, toPlainTime, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { errorStatus, errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { ConfirmDialog, SelectField, TextField } from "@/ui";
import { formatReminderDay, formatReminderDue, formatReminderInstant, isUnconfirmed } from "./reminder-view";

/** Días que ofrece «Posponer», además de elegir uno. */
const SNOOZE_DAYS = [1, 3, 7] as const;
const CUSTOM = "custom";

/** Una toma se da, como mucho, un día antes de su hora: antes es que el día está mal puesto. */
const MAX_EARLY_MS = 24 * 3_600_000;

type DialogKind = "doneOther" | "doneAt" | "skip" | "snooze" | "remove";
interface OpenDialog {
  kind: DialogKind;
  reminder: Reminder;
  today: PlainDate;
}

export interface ReminderActions {
  busy: boolean;
  /**
   * Hecho hoy, sin preguntar. Salvo una toma sin confirmar, que pregunta la hora proponiendo la prevista
   * (RF-NUC-169 k), y lo que se cierra registrándolo, que abre su formulario (RF-NUC-175).
   */
  complete(reminder: Reminder): void;
  /** Se repite: sin preguntar (viene otro). Si no, pide confirmación. */
  skip(reminder: Reminder): void;
  snoozeTomorrow(reminder: Reminder): void;
  openDialog(kind: "doneOther" | "snooze" | "remove", reminder: Reminder): void;
  /** Resultado (región `status`), error y diálogos: se pinta UNA vez junto a la lista. */
  feedback: ReactNode;
}

/**
 * Acciones sobre los recordatorios de una lista (RF-NUC-83). `onChanged`: tras cada escritura
 * correcta, para lo que lea un módulo además de los recordatorios (sus tareas del hogar).
 * Viven en la lista y no en la fila: al completar uno, su fila desaparece antes de que haya que
 * anunciar el siguiente.
 * Cuando la fila se va, el foco pasa al anuncio; si se queda, vuelve al botón.
 */
export function useReminderActions(household: Pick<HouseholdView, "id" | "timezone">, onStale: () => void, onChanged?: () => void): ReminderActions {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const completeReminder = useCompleteReminder();
  const skipReminder = useSkipReminder();
  const snoozeReminder = useSnoozeReminder();
  const removeReminder = useRemoveReminder();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [badDoneAt, setBadDoneAt] = useState(false);
  const [choice, setChoice] = useState("1");
  const [result, setResult] = useState<{ text: string; focus: boolean } | null>(null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const status = useRef<HTMLOutputElement>(null);

  useEffect(() => {
    if (result?.focus) status.current?.focus({ preventScroll: true });
  }, [result]);

  const busy = completeReminder.isPending || skipReminder.isPending || snoozeReminder.isPending || removeReminder.isPending;
  const today = () => todayIn(household.timezone, new Date());
  const idOf = (reminder: Reminder) => ({ householdId: household.id, reminderId: reminder.id });

  function start(): void {
    setFailure(null);
    setResult(null);
  }

  function finish(text: string, focus: boolean): void {
    setDialog(null);
    setResult({ text, focus });
    onChanged?.();
  }

  function onError(error: unknown): void {
    setFailure({ error });
    // Otra persona lo ha cerrado o borrado: lo que se ve ya no vale.
    const code = errorStatus(error);
    if (code === 404 || code === 409) onStale();
  }

  /**
   * Lo que se anuncia al cerrar `from`. Cerrar una sin confirmar no crea otra (RF-NUC-169 j):
   * que no haya siguiente no quiere decir que la serie haya terminado.
   */
  function closedText(kind: "done" | "skipped", from: Reminder, { reminder, next }: ReminderClosed): string {
    const { title } = reminder;
    if (next) return t(`core.reminders.result.${kind}Next`, { title, date: formatReminderDue(next, locale, household.timezone) });
    const last = reminder.recurrence && !isUnconfirmed(from);
    return t(`core.reminders.result.${kind}${last ? "Last" : ""}`, { title });
  }

  function complete(reminder: Reminder, when: { completedOn?: PlainDate; doneAt?: string } = {}): void {
    start();
    completeReminder.mutate({ ...idOf(reminder), ...when }, { onSuccess: (closed) => finish(closedText("done", reminder, closed), true), onError });
  }

  function runSkip(reminder: Reminder): void {
    start();
    skipReminder.mutate(idOf(reminder), { onSuccess: (closed) => finish(closedText("skipped", reminder, closed), true), onError });
  }

  function snooze(reminder: Reminder, until: PlainDate): void {
    start();
    snoozeReminder.mutate(
      { ...idOf(reminder), until },
      {
        onSuccess: (saved) =>
          finish(
            t("core.reminders.result.snoozed", {
              title: saved.title,
              date: saved.snoozedUntil ? formatReminderInstant(saved.snoozedUntil, locale, household.timezone) : formatReminderDay(until, locale),
            }),
            false,
          ),
        onError,
      },
    );
  }

  function runRemove(reminder: Reminder): void {
    start();
    removeReminder.mutate(idOf(reminder), { onSuccess: () => finish(t("core.reminders.result.removed", { title: reminder.title }), true), onError });
  }

  function open(kind: DialogKind, reminder: Reminder): void {
    const day = today();
    start();
    setChoice("1");
    setDate(addToPlainDate(day, { days: kind === "doneOther" ? -1 : 1 }));
    setDialog({ kind, reminder, today: day });
  }

  function askDoneAt(reminder: Reminder, dueAt: string): void {
    start();
    setBadDoneAt(false);
    setDate(toPlainDate(new Date(dueAt), household.timezone));
    setTime(toPlainTime(new Date(dueAt), household.timezone));
    setDialog({ kind: "doneAt", reminder, today: today() });
  }

  /** «Hecho»: lo que se cierra registrándolo abre su formulario y sigue pendiente hasta guardarlo. */
  function markDone(reminder: Reminder): void {
    const path = reminder.completionForm?.path;
    if (path) router.history.push(path);
    else if (isUnconfirmed(reminder) && reminder.dueAt) askDoneAt(reminder, reminder.dueAt);
    // Con la hora del toque: si entretanto ha quedado sin confirmar, no se apunta a la prevista.
    else if (reminder.missedPolicy === "CONFIRM" && reminder.dueAt && Date.parse(reminder.dueAt) <= Date.now()) complete(reminder, { doneAt: new Date().toISOString() });
    else complete(reminder);
  }

  function close(): void {
    setDialog(null);
    setFailure(null);
  }

  const kind = dialog?.kind;
  const title = dialog?.reminder.title ?? "";
  const tomorrow = dialog ? addToPlainDate(dialog.today, { days: 1 }) : "";
  const until = dialog && choice !== CUSTOM ? addToPlainDate(dialog.today, { days: Number(choice) }) : date;
  const doneAt = kind === "doneAt" && isPlainDate(date) && time ? zonedInstant(date, time, household.timezone) : null;
  const invalid = dialog !== null && ((kind === "doneAt" && doneAt === null) || (kind === "doneOther" && (!isPlainDate(date) || date > dialog.today)) || (kind === "snooze" && (!isPlainDate(until) || until < tomorrow)));

  function confirm(): void {
    if (!dialog || invalid) return;
    if (dialog.kind === "doneOther") complete(dialog.reminder, { completedOn: date });
    else if (dialog.kind === "doneAt") {
      if (!doneAt) return;
      // Se mira al confirmar: con el diálogo abierto, la hora de ahora avanza.
      if (doneAt.getTime() > Date.now() || doneAt.getTime() < Date.parse(dialog.reminder.dueAt ?? "") - MAX_EARLY_MS) setBadDoneAt(true);
      else complete(dialog.reminder, { doneAt: doneAt.toISOString() });
    }
    else if (dialog.kind === "skip") runSkip(dialog.reminder);
    else if (dialog.kind === "snooze") snooze(dialog.reminder, until);
    else runRemove(dialog.reminder);
  }

  const TITLES: Record<DialogKind, string> = { doneOther: "doneTitle", doneAt: "doneAtTitle", skip: "skipTitle", snooze: "snoozeTitle", remove: "removeTitle" };
  const LABELS: Record<DialogKind, string> = { doneOther: "done", doneAt: "done", skip: "skip", snooze: "snooze", remove: "remove" };

  const alert = failure ? (
    <p role="alert" className="text-sm text-danger" data-testid="reminder-error">
      {errorText(failure.error) ?? t("core.server.unreachable")}
    </p>
  ) : null;

  const feedback = (
    <>
      {/* `<output>` es una región `role="status"`: se anuncia al cambiar. */}
      <output
        ref={status}
        tabIndex={-1}
        className={result ? "sticky top-2 block z-10 rounded-card border border-border bg-surface p-3 text-sm outline-none" : "sr-only"}
        data-testid="reminder-status"
      >
        {result?.text}
      </output>
      {dialog ? null : alert}
      <ConfirmDialog
        open={dialog !== null}
        title={kind ? t(`core.reminders.dialog.${TITLES[kind]}`, { title }) : ""}
        confirmLabel={kind ? t(`core.reminders.action.${LABELS[kind]}`) : ""}
        cancelLabel={t("common.cancel")}
        danger={kind === "remove"}
        pending={busy}
        confirmDisabled={invalid}
        onConfirm={confirm}
        onCancel={close}
      >
        {dialog && kind === "doneOther" ? (
          <TextField label={t("core.reminders.dialog.doneDate")} type="date" value={date} max={dialog.today} required onChange={(event) => setDate(event.target.value)} />
        ) : null}
        {dialog && kind === "doneAt" ? (
          <>
            <p>{t("core.reminders.dialog.doneAtBody")}</p>
            <TextField label={t("core.reminders.dialog.doneDate")} type="date" value={date} max={dialog.today} required onChange={(event) => setDate(event.target.value)} />
            <TextField label={t("core.reminders.dialog.doneAtTime")} type="time" value={time} required onChange={(event) => setTime(event.target.value)} />
            {badDoneAt ? (
              <p role="alert" className="text-sm text-danger">
                {t("core.reminders.dialog.doneAtInvalid")}
              </p>
            ) : null}
          </>
        ) : null}
        {kind === "skip" ? <p>{t("core.reminders.dialog.skipBody")}</p> : null}
        {dialog && kind === "snooze" ? (
          <>
            <p>{t("core.reminders.dialog.snoozeBody")}</p>
            <SelectField
              label={t("core.reminders.dialog.snoozeUntil")}
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
              options={[
                ...SNOOZE_DAYS.map((days) => ({
                  value: String(days),
                  label: t(`core.reminders.dialog.in${days}`, { date: formatReminderDay(addToPlainDate(dialog.today, { days }), locale) }),
                })),
                { value: CUSTOM, label: t("core.reminders.dialog.custom") },
              ]}
            />
            {choice === CUSTOM ? (
              <TextField label={t("core.reminders.dialog.snoozeDate")} type="date" value={date} min={tomorrow} required onChange={(event) => setDate(event.target.value)} />
            ) : null}
          </>
        ) : null}
        {kind === "remove" ? <p>{t(dialog?.reminder.recurrence ? "core.reminders.dialog.removeSeries" : "core.reminders.dialog.removeBody")}</p> : null}
        {alert}
      </ConfirmDialog>
    </>
  );

  return {
    busy,
    complete: markDone,
    // Se repite, o es una sin confirmar (la siguiente ya existe): sin preguntar.
    skip: (reminder) => (reminder.recurrence || isUnconfirmed(reminder) ? runSkip(reminder) : open("skip", reminder)),
    snoozeTomorrow: (reminder) => snooze(reminder, addToPlainDate(today(), { days: 1 })),
    openDialog: open,
    feedback,
  };
}
