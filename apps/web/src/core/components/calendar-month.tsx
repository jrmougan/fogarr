import { useLocale, useTranslations } from "use-intl";
import { useCalendar } from "@fogarr/core/client";
import { calendarItemsOn, calendarMonthGrid, countCalendarByDay, monthBounds, monthOf, shiftMonth } from "@fogarr/core/kernel";
import { formatPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { Button, cn, Icon } from "@/ui";
import { calendarQueryFilters, CalendarLoadError, CalendarNotices, monthTitle, type CalendarViewProps } from "./calendar-agenda";
import { CalendarEntryRow } from "./calendar-entry-row";

/** Puntos que se pintan como mucho en un día; con más, el número. */
const MAX_DOTS = 3;

/**
 * Vista Mes (RF-NUC-101): cuadrícula de lunes a domingo con puntos por día, navegación por
 * meses y, debajo, la lista del día elegido. Consulta el mes entero. Cada día es un botón.
 */
export function CalendarMonth({
  month,
  day,
  onNavigate,
  ...props
}: CalendarViewProps & {
  /** "YYYY-MM". */
  month: string;
  /** Día elegido; si no es de este mes, el de hoy o el día 1. */
  day: PlainDate | null;
  /** Cambia de mes o de día (`undefined`: el de hoy). */
  onNavigate(next: { month?: string; day?: PlainDate }): void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const { householdId, today, sources } = props;
  const { from, to } = monthBounds(month);
  const query = useCalendar(householdId, { from, to, ...calendarQueryFilters(props) });
  const weeks = calendarMonthGrid(month);
  const selected = day && monthOf(day) === month ? day : monthOf(today) === month ? today : from;
  const items = query.data?.items ?? [];
  const counts = countCalendarByDay(items);
  const title = monthTitle(month, locale);
  const weekdays = (weeks[0] ?? []).map((cell) => ({
    short: formatPlainDate(cell.date, locale, { weekday: "short" }),
    long: formatPlainDate(cell.date, locale, { weekday: "long" }),
  }));
  const dayItems = calendarItemsOn(items, selected);

  return (
    <div className="flex flex-col gap-4" data-testid="calendar-month" data-month={month}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold" data-testid="calendar-month-title">
          {title}
        </h2>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => onNavigate({ month: shiftMonth(month, -1) })} aria-label={t("core.calendar.month.previous")} title={t("core.calendar.month.previous")} data-testid="calendar-month-previous">
            <Icon name="ChevronLeft" />
          </Button>
          <Button variant="secondary" onClick={() => onNavigate({})} data-testid="calendar-month-today">
            {t("core.calendar.month.today")}
          </Button>
          <Button variant="secondary" onClick={() => onNavigate({ month: shiftMonth(month, 1) })} aria-label={t("core.calendar.month.next")} title={t("core.calendar.month.next")} data-testid="calendar-month-next">
            <Icon name="ChevronRight" />
          </Button>
        </div>
      </div>
      {query.isError ? <CalendarLoadError onRetry={() => void query.refetch()} /> : null}
      {query.data ? <CalendarNotices output={query.data} sources={sources} /> : null}
      <fieldset className="flex min-w-0 flex-col gap-1">
        <legend className="sr-only">{t("core.calendar.month.grid", { month: title })}</legend>
        <div className="grid grid-cols-7 gap-1" aria-hidden="true">
          {weekdays.map((weekday) => (
            <span key={weekday.long} className="text-center text-xs text-muted">
              {weekday.short}
            </span>
          ))}
        </div>
        {weeks.map((week) => (
          <div key={week[0]?.date} className="grid grid-cols-7 gap-1">
            {week.map((cell) => {
              const count = counts.get(cell.date) ?? 0;
              const isSelected = cell.date === selected;
              const label = t("core.calendar.month.day", { date: formatPlainDate(cell.date, locale, { weekday: "long", day: "numeric", month: "long" }), count });
              return (
                <button
                  key={cell.date}
                  type="button"
                  aria-pressed={isSelected}
                  aria-label={label}
                  aria-current={cell.date === today ? "date" : undefined}
                  onClick={() => onNavigate({ month: monthOf(cell.date), day: cell.date })}
                  className={cn(
                    "flex min-h-14 flex-col items-center justify-start gap-1 rounded-card border p-1 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                    isSelected ? "border-primary bg-surface font-semibold" : "border-border hover:bg-surface",
                    cell.inMonth ? "text-text" : "text-muted",
                    cell.date === today ? "text-primary" : "",
                  )}
                  data-testid="calendar-day"
                  data-date={cell.date}
                  data-count={count}
                >
                  <span>{Number(cell.date.slice(8, 10))}</span>
                  {count > MAX_DOTS ? (
                    <span className="text-xs text-primary" data-testid="calendar-day-count">
                      {count}
                    </span>
                  ) : count > 0 ? (
                    <span className="flex gap-0.5" data-testid="calendar-day-dots">
                      {Array.from({ length: count }, (_, index) => (
                        <span key={index} className="size-1.5 rounded-full bg-primary" />
                      ))}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </fieldset>
      <section className="flex flex-col gap-2" data-testid="calendar-day-list" data-date={selected}>
        <h3 className="text-base font-semibold">{formatPlainDate(selected, locale, { weekday: "long", day: "numeric", month: "long" })}</h3>
        {query.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {query.isSuccess && dayItems.length === 0 ? (
          <p className="text-sm text-muted" data-testid="calendar-day-empty">
            {t("core.calendar.emptyDay")}
          </p>
        ) : null}
        <ul className="flex flex-col gap-2">
          {dayItems.map((entry) => (
            <CalendarEntryRow key={entry.id} entry={entry} timezone={props.timezone} sources={sources} memberName={props.memberName} actions={props.actions} showDay={false} />
          ))}
        </ul>
      </section>
    </div>
  );
}
