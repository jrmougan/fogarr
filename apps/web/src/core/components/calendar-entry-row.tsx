import { useFormatter, useLocale, useTranslations } from "use-intl";
import type { CalendarEntry } from "@fogarr/core/contract";
import { formatPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";
import { Button, Icon } from "@/ui";
import { sourceOf, type CalendarSourceInfo } from "./calendar-sources";
import { ReminderTitle, useAssigneeText } from "./reminder-row";
import { canMarkDone } from "./reminder-view";
import type { ReminderActions } from "./use-reminder-actions";

/**
 * Nombre de una fuente por su `moduleId`: el de su descriptor, o el texto `<módulo>.module.name`
 * si sus mensajes están cargados (el widget del panel no tiene el registro), o su id.
 */
export function useSourceName(sources: readonly CalendarSourceInfo[]): (moduleId: string) => string {
  const t = useTranslations();
  return (moduleId) => {
    const source = sourceOf(sources, moduleId);
    if (source) return t(source.nameKey);
    const key = `${moduleId}.module.name`;
    return t.has(key) ? t(key) : moduleId;
  };
}

/** Hora de un elemento con hora, en la zona del hogar. */
export function formatEntryTime(instant: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(new Date(instant));
}

/** Día de un elemento en la agenda («lun, 21 dic»). */
export function formatEntryDay(date: PlainDate, locale: string): string {
  return formatPlainDate(date, locale, { weekday: "short", day: "numeric", month: "short" });
}

export interface CalendarEntryActions {
  run: ReminderActions;
  /** `core.reminder.complete` y hogar no archivado. */
  enabled: boolean;
}

/**
 * Un elemento de la agenda (RF-NUC-100): icono de su módulo, título con enlace a su entidad,
 * día y hora, miembros implicados e importe si lo hay. Un recordatorio pendiente lleva además
 * «Hecho», «Posponer» (mañana, una semana o el día que se elija) y «Omitir» (RF-NUC-103).
 */
export function CalendarEntryRow({
  entry,
  timezone,
  sources,
  memberName,
  actions,
  showDay = true,
}: {
  entry: CalendarEntry;
  timezone: string;
  sources: readonly CalendarSourceInfo[];
  memberName(memberId: string): string;
  actions: CalendarEntryActions;
  /** En la lista de un día de la vista Mes el día ya está en el título. */
  showDay?: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const format = useFormatter();
  const sourceName = useSourceName(sources);
  const assigneeText = useAssigneeText();
  const source = sourceOf(sources, entry.moduleId);
  const { reminder, title } = entry;
  // Una rutina de un módulo con acceso de solo lectura no se marca (`canComplete: false`).
  const pendingReminder = reminder && reminder.status === "PENDING" && reminder.canComplete !== false ? reminder : null;
  const acts = actions.enabled && pendingReminder !== null;

  const when = [
    ...(showDay ? [formatEntryDay(entry.date, locale)] : []),
    entry.allDay || !entry.startsAt
      ? t("core.calendar.allDay")
      : [entry.startsAt, entry.endsAt].filter((instant): instant is string => instant !== null).map((instant) => formatEntryTime(instant, locale, timezone)).join("–"),
  ].join(" · ");

  return (
    <li
      className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3"
      data-testid="calendar-entry"
      data-entry={entry.id}
      data-title={title}
      data-source={entry.moduleId}
      data-overdue={entry.overdue}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 text-muted">
          <Icon name={entry.icon ?? source?.icon ?? "Calendar"} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="font-medium break-words">
            <ReminderTitle reminder={{ title, path: entry.path }} />
          </p>
          <p className={entry.overdue ? "text-sm text-danger" : "text-sm text-muted"}>
            {entry.overdue ? <span className="font-semibold">{t("core.reminders.overdue")} · </span> : null}
            <span>{sourceName(entry.moduleId)} · </span>
            <time dateTime={entry.startsAt ?? entry.date}>{when}</time>
          </p>
          <p className="text-sm text-muted">
            {/* Un recordatorio por turnos dice a quién le toca (RF-NUC-168). */}
            {reminder ? assigneeText(reminder, memberName) : entry.memberIds.length > 0 ? t("core.reminders.assignedTo", { names: format.list(entry.memberIds.map(memberName)) }) : t("core.reminders.everyone")}
            {entry.amount ? ` · ${formatMoney(entry.amount.cents, entry.amount.currency, locale)}` : null}
          </p>
        </div>
      </div>
      {acts && pendingReminder ? (
        <div className="flex flex-wrap gap-2">
          {canMarkDone(pendingReminder) ? (
            <Button onClick={() => actions.run.complete(pendingReminder)} disabled={actions.run.busy} aria-label={t("core.reminders.action.doneOf", { title })} data-testid="calendar-done">
              <Icon name="Check" />
              {t("core.reminders.action.done")}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            onClick={() => actions.run.openDialog("snooze", pendingReminder)}
            disabled={actions.run.busy}
            aria-label={t("core.reminders.action.snoozeOf", { title })}
            data-testid="calendar-snooze"
          >
            {t("core.reminders.action.snooze")}
          </Button>
          <Button variant="ghost" onClick={() => actions.run.skip(pendingReminder)} disabled={actions.run.busy} aria-label={t("core.reminders.action.skipOf", { title })} data-testid="calendar-skip">
            {t("core.reminders.action.skip")}
          </Button>
        </div>
      ) : null}
    </li>
  );
}
