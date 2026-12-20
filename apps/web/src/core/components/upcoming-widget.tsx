import { Link } from "@tanstack/react-router";
import { useFormatter, useLocale, useTranslations } from "use-intl";
import { useCalendar, useHousehold } from "@fogarr/core/client";
import type { CalendarEntry, Reminder } from "@fogarr/core/contract";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import type { WidgetProps } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { formatEntryDay, formatEntryTime, useSourceName } from "./calendar-entry-row";
import { CORE_CALENDAR_SOURCE } from "./calendar-sources";
import { ReminderDueText, ReminderSnoozedText, ReminderTitle } from "./reminder-row";
import { useReminderActions } from "./use-reminder-actions";
import { useToday } from "./use-today";
import { WidgetError, WidgetLoading } from "./widget-frame";

/** Elementos que enseña el widget, y hasta cuántos días vista (RF-NUC-64 a). */
export const UPCOMING_WIDGET_REMINDERS = 5;
const UPCOMING_DAYS = 14;

/**
 * Widget del núcleo «Próximamente» (RF-NUC-64 a): recordatorios vencidos y lo que hay en la
 * agenda los próximos 14 días (recordatorios y elementos de los módulos), con «Hecho» y
 * «Posponer» a mañana en los recordatorios. Los días son los de la zona del hogar.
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
  const run = useReminderActions({ id: householdId, timezone }, () => void agenda.refetch());
  if (agenda.isPending) return <WidgetLoading title={title} />;
  if (agenda.isError) return <WidgetError title={title} onRetry={() => void agenda.refetch()} />;
  const items = agenda.data.items.slice(0, UPCOMING_WIDGET_REMINDERS);
  const failed = agenda.data.errors.map((error) => sourceName(error.moduleId));

  return (
    <Card title={title}>
      {run.feedback}
      {items.length === 0 ? (
        <p className="text-sm text-muted" data-testid="upcoming-empty">
          {t("core.reminders.upcoming.empty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="upcoming-list">
          {items.map((entry) =>
            entry.reminder ? (
              <ReminderItem key={entry.id} reminder={entry.reminder} today={today} timezone={timezone} canComplete={canComplete} run={run} />
            ) : (
              <ModuleItem key={entry.id} entry={entry} timezone={timezone} sourceName={sourceName} />
            ),
          )}
        </ul>
      )}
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
  return (
    <li className="flex flex-wrap items-center gap-2" data-reminder={reminder.title}>
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-sm font-medium break-words">
          <ReminderTitle reminder={reminder} />
        </p>
        <ReminderDueText reminder={reminder} today={today} timezone={timezone} />
        <ReminderSnoozedText reminder={reminder} timezone={timezone} />
      </div>
      {canComplete && reminder.status === "PENDING" ? (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => run.complete(reminder)} disabled={run.busy} aria-label={t("core.reminders.action.doneOf", { title: reminder.title })} data-testid="upcoming-done">
            <Icon name="Check" />
            {t("core.reminders.action.done")}
          </Button>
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
