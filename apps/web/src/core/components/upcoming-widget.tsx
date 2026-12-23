import { Link } from "@tanstack/react-router";
import { useFormatter, useLocale, useTranslations } from "use-intl";
import { useCalendar, useHousehold, useReminders } from "@fogarr/core/client";
import type { CalendarEntry, Reminder } from "@fogarr/core/contract";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import type { WidgetProps } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { formatEntryDay, formatEntryTime, useSourceName } from "./calendar-entry-row";
import { CORE_CALENDAR_SOURCE } from "./calendar-sources";
import { ReminderDueText, ReminderSnoozedText, ReminderTitle } from "./reminder-row";
import { canMarkDone, isUnconfirmed } from "./reminder-view";
import { useReminderActions } from "./use-reminder-actions";
import { useToday } from "./use-today";
import { WidgetError, WidgetLoading } from "./widget-frame";

/** Elementos que enseña el widget, y hasta cuántos días vista (RF-NUC-64 a). */
export const UPCOMING_WIDGET_REMINDERS = 5;
const UPCOMING_DAYS = 14;

/**
 * Widget del núcleo «Próximamente» (RF-NUC-64 a): lo que hay en la agenda (vencidos y próximos
 * 14 días: recordatorios que salen en el calendario y elementos de los módulos), con «Hecho» y
 * «Posponer» a mañana en los recordatorios. Antes, las tomas sin confirmar con su número, aunque
 * no salgan en el calendario, con «Hecho» y «Omitir» (RF-NUC-169 k). Los días son los de la zona
 * del hogar.
 */
export function UpcomingWidget({ householdId, title }: WidgetProps) {
  const household = useHousehold(householdId);
  if (household.isPending) return <WidgetLoading title={title} />;
  if (household.isError) return <WidgetError title={title} onRetry={() => void household.refetch()} />;
  const { timezone, permissions, status } = household.data;
  return (
    <UpcomingEntries
      householdId={householdId}
      title={title}
      timezone={timezone}
      canComplete={status !== "ARCHIVED" && permissions.includes("core.reminder.complete")}
    />
  );
}

function UpcomingEntries({ householdId, title, timezone, canComplete }: { householdId: string; title: string; timezone: string; canComplete: boolean }) {
  const t = useTranslations();
  const format = useFormatter();
  const sourceName = useSourceName([CORE_CALENDAR_SOURCE]);
  const today = useToday(timezone);
  const agenda = useCalendar(householdId, { from: today, to: addToPlainDate(today, { days: UPCOMING_DAYS }), includeOverdue: true });
  const unconfirmed = useReminders(householdId, { status: "UNCONFIRMED" });
  const run = useReminderActions({ id: householdId, timezone }, () => {
    void agenda.refetch();
    void unconfirmed.refetch();
  });
  if (agenda.isPending || unconfirmed.isPending) return <WidgetLoading title={title} />;
  if (agenda.isError || unconfirmed.isError)
    return (
      <WidgetError
        title={title}
        onRetry={() => {
          if (agenda.isError) void agenda.refetch();
          if (unconfirmed.isError) void unconfirmed.refetch();
        }}
      />
    );
  const allUnconfirmed = unconfirmed.data.pages.flatMap((page) => page.items);
  // Primero las sin confirmar y después la agenda, hasta el máximo entre las dos (RF-NUC-169 k).
  const firstUnconfirmed = allUnconfirmed.slice(0, UPCOMING_WIDGET_REMINDERS);
  const rows = { unconfirmed: firstUnconfirmed, pending: agenda.data.items.filter((item) => !item.done).slice(0, Math.max(0, UPCOMING_WIDGET_REMINDERS - firstUnconfirmed.length)) };
  const failed = agenda.data.errors.map((error) => sourceName(error.moduleId));
  const reminderItem = (reminder: Reminder) => <ReminderItem key={reminder.id} reminder={reminder} today={today} timezone={timezone} canComplete={canComplete} run={run} />;

  return (
    <Card title={title}>
      {run.feedback}
      {rows.unconfirmed.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="upcoming-unconfirmed">
          <h3 className="text-sm font-semibold text-danger">
            {t(unconfirmed.hasNextPage ? "core.reminders.group.unconfirmedMore" : "core.reminders.group.unconfirmed", { count: allUnconfirmed.length })}
          </h3>
          <ul className="flex flex-col gap-3">{rows.unconfirmed.map(reminderItem)}</ul>
        </section>
      ) : null}
      {rows.unconfirmed.length === 0 && rows.pending.length === 0 ? (
        <p className="text-sm text-muted" data-testid="upcoming-empty">
          {t("core.reminders.upcoming.empty")}
        </p>
      ) : null}
      {rows.pending.length > 0 ? (
        <ul className="flex flex-col gap-3" data-testid="upcoming-list">
          {rows.pending.map((entry) => (entry.reminder ? reminderItem(entry.reminder) : <ModuleItem key={entry.id} entry={entry} timezone={timezone} sourceName={sourceName} />))}
        </ul>
      ) : null}
      {failed.length > 0 ? (
        <p className="text-xs text-muted" data-testid="upcoming-partial">
          {t("core.calendar.upcoming.partial", { modules: format.list(failed) })}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-x-4">
        <Link to="/h/$householdId/reminders" params={{ householdId }} className="inline-flex min-h-11 items-center self-start text-sm text-primary hover:underline" data-testid="upcoming-open">
          {t("core.reminders.upcoming.open")}
        </Link>
        <Link to="/h/$householdId/calendar" params={{ householdId }} className="inline-flex min-h-11 items-center self-start text-sm text-primary hover:underline" data-testid="upcoming-calendar">
          {t("core.calendar.upcoming.open")}
        </Link>
      </div>
    </Card>
  );
}

/** Un recordatorio: «Hecho» y «Posponer» a mañana; una toma sin confirmar, «Hecho» y «Omitir». */
function ReminderItem({
  reminder,
  today,
  timezone,
  canComplete,
  run,
}: {
  reminder: Reminder;
  today: string;
  timezone: string;
  canComplete: boolean;
  run: ReturnType<typeof useReminderActions>;
}) {
  const t = useTranslations();
  const markable = canComplete && reminder.canComplete !== false;
  const unconfirmedRow = isUnconfirmed(reminder);
  return (
    <li className="flex flex-wrap items-center gap-2" data-reminder={reminder.title} data-status={reminder.status}>
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-sm font-medium break-words">
          <ReminderTitle reminder={reminder} />
        </p>
        <ReminderDueText reminder={reminder} today={today} timezone={timezone} />
        <ReminderSnoozedText reminder={reminder} timezone={timezone} />
      </div>
      {markable ? (
        <div className="flex gap-2">
          {canMarkDone(reminder) ? (
            <Button variant="secondary" onClick={() => run.complete(reminder)} disabled={run.busy} aria-label={t("core.reminders.action.doneOf", { title: reminder.title })} data-testid="upcoming-done">
              <Icon name="Check" />
              {t("core.reminders.action.done")}
            </Button>
          ) : null}
          {unconfirmedRow ? (
            <Button variant="ghost" onClick={() => run.skip(reminder)} disabled={run.busy} aria-label={t("core.reminders.action.skipOf", { title: reminder.title })} data-testid="upcoming-skip">
              {t("core.reminders.action.skip")}
            </Button>
          ) : (
            <Button
              variant="ghost"
              onClick={() => run.snoozeTomorrow(reminder)}
              disabled={run.busy}
              aria-label={t("core.reminders.action.snoozeTomorrowOf", { title: reminder.title })}
              title={t("core.reminders.action.snoozeTomorrowOf", { title: reminder.title })}
              data-testid="upcoming-snooze"
            >
              {t("core.reminders.action.snoozeTomorrow")}
            </Button>
          )}
        </div>
      ) : null}
    </li>
  );
}

/** Un elemento de un módulo: su icono, título con enlace, día y hora. */
function ModuleItem({ entry, timezone, sourceName }: { entry: CalendarEntry; timezone: string; sourceName(moduleId: string): string }) {
  const t = useTranslations();
  const locale = useLocale();
  const when = [formatEntryDay(entry.date, locale), ...(entry.allDay || !entry.startsAt ? [] : [formatEntryTime(entry.startsAt, locale, timezone)])].join(" · ");
  return (
    <li className="flex items-start gap-2" data-entry={entry.id} data-source={entry.moduleId}>
      <span className="mt-0.5 text-muted">
        <Icon name={entry.icon ?? "Calendar"} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium break-words">
          <ReminderTitle reminder={{ title: entry.title, path: entry.path }} />
        </p>
        <p className="text-sm text-muted">
          {sourceName(entry.moduleId)} · <time dateTime={entry.startsAt ?? entry.date}>{entry.allDay ? `${when} · ${t("core.calendar.allDay")}` : when}</time>
        </p>
      </div>
    </li>
  );
}
