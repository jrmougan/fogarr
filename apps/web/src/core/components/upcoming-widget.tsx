import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold, useReminders } from "@fogarr/core/client";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import type { Reminder } from "@fogarr/core/contract";
import type { WidgetProps } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { ReminderDueText, ReminderSnoozedText, ReminderTitle } from "./reminder-row";
import { isUnconfirmed, upcomingRows } from "./reminder-view";
import { useReminderActions } from "./use-reminder-actions";
import { useToday } from "./use-today";
import { WidgetError, WidgetLoading } from "./widget-frame";

/** Recordatorios que enseña el widget, y hasta cuántos días vista (RF-NUC-64 a). */
export const UPCOMING_WIDGET_REMINDERS = 5;
const UPCOMING_DAYS = 14;

/**
 * Widget del núcleo «Próximamente» (RF-NUC-64 a): recordatorios vencidos y de los próximos 14
 * días que salen en el calendario (`inCalendar`, RF-NUC-169 d), con «Hecho» y «Posponer» a
 * mañana. Antes, las tomas sin confirmar con su número, aunque no salgan en el calendario, con
 * «Hecho» y «Omitir» (RF-NUC-169 k). Los días son los de la zona del hogar.
 */
export function UpcomingWidget({ householdId, title }: WidgetProps) {
  const household = useHousehold(householdId);
  if (household.isPending) return <WidgetLoading title={title} />;
  if (household.isError) return <WidgetError title={title} onRetry={() => void household.refetch()} />;
  const { timezone, permissions, status } = household.data;
  return (
    <UpcomingReminders
      householdId={householdId}
      title={title}
      timezone={timezone}
      canComplete={status !== "ARCHIVED" && permissions.includes("core.reminder.complete")}
    />
  );
}

function UpcomingReminders({ householdId, title, timezone, canComplete }: { householdId: string; title: string; timezone: string; canComplete: boolean }) {
  const t = useTranslations();
  const today = useToday(timezone);
  const list = useReminders(householdId, { to: addToPlainDate(today, { days: UPCOMING_DAYS }), limit: UPCOMING_WIDGET_REMINDERS, inCalendar: true });
  const unconfirmed = useReminders(householdId, { status: "UNCONFIRMED" });
  const run = useReminderActions({ id: householdId, timezone }, () => {
    void list.refetch();
    void unconfirmed.refetch();
  });
  if (list.isPending || unconfirmed.isPending) return <WidgetLoading title={title} />;
  if (list.isError || unconfirmed.isError)
    return (
      <WidgetError
        title={title}
        onRetry={() => {
          if (list.isError) void list.refetch();
          if (unconfirmed.isError) void unconfirmed.refetch();
        }}
      />
    );
  const allUnconfirmed = unconfirmed.data.pages.flatMap((page) => page.items);
  const rows = upcomingRows(allUnconfirmed, list.data.pages[0]?.items ?? [], UPCOMING_WIDGET_REMINDERS);

  const item = (reminder: Reminder) => {
    const markable = canComplete && reminder.canComplete !== false;
    const unconfirmedRow = isUnconfirmed(reminder);
    return (
      <li key={reminder.id} className="flex flex-wrap items-center gap-2" data-reminder={reminder.title} data-status={reminder.status}>
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-sm font-medium break-words">
            <ReminderTitle reminder={reminder} />
          </p>
          <ReminderDueText reminder={reminder} today={today} timezone={timezone} />
          <ReminderSnoozedText reminder={reminder} timezone={timezone} />
        </div>
        {markable ? (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => run.complete(reminder)}
              disabled={run.busy}
              aria-label={t("core.reminders.action.doneOf", { title: reminder.title })}
              data-testid="upcoming-done"
            >
              <Icon name="Check" />
              {t("core.reminders.action.done")}
            </Button>
            {unconfirmedRow ? (
              <Button
                variant="ghost"
                onClick={() => run.skip(reminder)}
                disabled={run.busy}
                aria-label={t("core.reminders.action.skipOf", { title: reminder.title })}
                data-testid="upcoming-skip"
              >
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
  };

  return (
    <Card title={title}>
      {run.feedback}
      {rows.unconfirmed.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="upcoming-unconfirmed">
          <h3 className="text-sm font-semibold text-danger">
            {t(unconfirmed.hasNextPage ? "core.reminders.group.unconfirmedMore" : "core.reminders.group.unconfirmed", { count: allUnconfirmed.length })}
          </h3>
          <ul className="flex flex-col gap-3">{rows.unconfirmed.map(item)}</ul>
        </section>
      ) : null}
      {rows.unconfirmed.length === 0 && rows.pending.length === 0 ? (
        <p className="text-sm text-muted" data-testid="upcoming-empty">
          {t("core.reminders.upcoming.empty")}
        </p>
      ) : null}
      {rows.pending.length > 0 ? (
        <ul className="flex flex-col gap-3" data-testid="upcoming-list">
          {rows.pending.map(item)}
        </ul>
      ) : null}
      <Link to="/h/$householdId/reminders" params={{ householdId }} className="inline-flex min-h-11 items-center self-start text-sm text-primary hover:underline" data-testid="upcoming-open">
        {t("core.reminders.upcoming.open")}
      </Link>
    </Card>
  );
}
