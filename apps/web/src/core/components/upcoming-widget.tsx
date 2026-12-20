import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold, useReminders } from "@fogarr/core/client";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import type { WidgetProps } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { ReminderDueText, ReminderSnoozedText, ReminderTitle } from "./reminder-row";
import { useReminderActions } from "./use-reminder-actions";
import { useToday } from "./use-today";
import { WidgetError, WidgetLoading } from "./widget-frame";

/** Recordatorios que enseña el widget, y hasta cuántos días vista (RF-NUC-64 a). */
export const UPCOMING_WIDGET_REMINDERS = 5;
const UPCOMING_DAYS = 14;

/**
 * Widget del núcleo «Próximamente» (RF-NUC-64 a): recordatorios vencidos y de los próximos 14
 * días, con «Hecho» y «Posponer» a mañana. Los días son los de la zona del hogar.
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
  const list = useReminders(householdId, { to: addToPlainDate(today, { days: UPCOMING_DAYS }), limit: UPCOMING_WIDGET_REMINDERS });
  const run = useReminderActions({ id: householdId, timezone }, () => void list.refetch());
  if (list.isPending) return <WidgetLoading title={title} />;
  if (list.isError) return <WidgetError title={title} onRetry={() => void list.refetch()} />;
  const items = (list.data.pages[0]?.items ?? []).slice(0, UPCOMING_WIDGET_REMINDERS);

  return (
    <Card title={title}>
      {run.feedback}
      {items.length === 0 ? (
        <p className="text-sm text-muted" data-testid="upcoming-empty">
          {t("core.reminders.upcoming.empty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="upcoming-list">
          {items.map((reminder) => (
            <li key={reminder.id} className="flex flex-wrap items-center gap-2" data-reminder={reminder.title}>
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-medium break-words">
                  <ReminderTitle reminder={reminder} />
                </p>
                <ReminderDueText reminder={reminder} today={today} timezone={timezone} />
                <ReminderSnoozedText reminder={reminder} timezone={timezone} />
              </div>
              {canComplete ? (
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
          ))}
        </ul>
      )}
      <Link to="/h/$householdId/reminders" params={{ householdId }} className="inline-flex min-h-11 items-center self-start text-sm text-primary hover:underline" data-testid="upcoming-open">
        {t("core.reminders.upcoming.open")}
      </Link>
    </Card>
  );
}
