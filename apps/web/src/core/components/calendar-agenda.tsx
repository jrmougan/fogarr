import { useLocale, useTranslations } from "use-intl";
import { useCalendar } from "@fogarr/core/client";
import type { CalendarListOutput } from "@fogarr/core/contract";
import { CALENDAR_AGENDA_DAYS, groupCalendarAgenda, type CalendarSource } from "@fogarr/core/kernel";
import { addToPlainDate, formatPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { Button } from "@/ui";
import { CalendarEntryRow, useSourceName, type CalendarEntryActions } from "./calendar-entry-row";
import type { CalendarSourceInfo } from "./calendar-sources";

/** Lo que comparten la vista Agenda y la vista Mes. */
export interface CalendarViewProps {
  householdId: string;
  timezone: string;
  today: PlainDate;
  sources: readonly CalendarSourceInfo[];
  /** Fuentes elegidas; vacío, todas. */
  modules: readonly CalendarSource[];
  /** «Solo lo mío»: mi `memberId`. */
  member: string | null;
  memberName(memberId: string): string;
  actions: CalendarEntryActions;
  /** Con algún filtro puesto el vacío se explica de otra manera. */
  filtered: boolean;
}

/** Filtros de la consulta comunes a las dos vistas. */
export function calendarQueryFilters({ modules, member }: Pick<CalendarViewProps, "modules" | "member">) {
  return { ...(modules.length > 0 ? { modules: [...modules] } : {}), ...(member ? { member } : {}) };
}

/** «Diciembre de 2026». */
export function monthTitle(month: string, locale: string): string {
  const text = formatPlainDate(`${month}-01`, locale, { month: "long", year: "numeric" });
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

/**
 * Avisos de una consulta de la agenda: un módulo cuyos datos no llegaron (RF-NUC-104; el resto
 * se pinta igual) y el corte por exceso de elementos.
 */
export function CalendarNotices({ output, sources }: { output: CalendarListOutput; sources: readonly CalendarSourceInfo[] }) {
  const t = useTranslations();
  const sourceName = useSourceName(sources);
  if (output.errors.length === 0 && !output.truncated) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="calendar-notices">
      {output.errors.map((error) => (
        <p key={error.moduleId} className="rounded-card border border-border bg-surface p-3 text-sm" data-testid="calendar-provider-error" data-module={error.moduleId}>
          {t("core.calendar.providerError", { module: sourceName(error.moduleId) })}
        </p>
      ))}
      {output.truncated ? (
        <p className="text-sm text-muted" data-testid="calendar-truncated">
          {t("core.calendar.truncated")}
        </p>
      ) : null}
    </div>
  );
}

/** Error de carga con reintento, como el resto de páginas. */
export function CalendarLoadError({ onRetry }: { onRetry(): void }) {
  const t = useTranslations();
  return (
    <>
      <p role="alert" className="text-sm text-danger" data-testid="calendar-error">
        {t("core.calendar.loadError")}
      </p>
      <Button variant="secondary" className="self-start" onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </>
  );
}

/**
 * Vista Agenda (RF-NUC-100): de hoy a 90 días, más los recordatorios vencidos, en secciones
 * «Vencido», «Hoy», «Mañana», «Esta semana» y un mes por sección.
 */
export function CalendarAgenda(props: CalendarViewProps) {
  const t = useTranslations();
  const locale = useLocale();
  const { householdId, today, sources } = props;
  const query = useCalendar(householdId, { from: today, to: addToPlainDate(today, { days: CALENDAR_AGENDA_DAYS }), includeOverdue: true, ...calendarQueryFilters(props) });

  if (query.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  if (query.isError) return <CalendarLoadError onRetry={() => void query.refetch()} />;
  const sections = groupCalendarAgenda(query.data.items, today);

  return (
    <div className="flex flex-col gap-4" data-testid="calendar-agenda">
      <CalendarNotices output={query.data} sources={sources} />
      {sections.length === 0 ? (
        <div className="flex flex-col gap-1 rounded-card border border-border bg-surface p-4" data-testid="calendar-empty">
          <p className="font-medium">{t(props.filtered ? "core.calendar.emptyFiltered" : "core.calendar.empty")}</p>
          {props.filtered ? null : <p className="text-sm text-muted">{t("core.calendar.emptyHint")}</p>}
        </div>
      ) : null}
      {sections.map((section) => (
        <section key={section.id} className="flex flex-col gap-2" data-testid={`calendar-section-${section.key}`} data-section={section.id}>
          <h2 className="text-base font-semibold">{section.month ? monthTitle(section.month, locale) : t(`core.calendar.section.${section.key as Exclude<typeof section.key, "month">}`)}</h2>
          <ul className="flex flex-col gap-2">
            {section.items.map((entry) => (
              <CalendarEntryRow key={entry.id} entry={entry} timezone={props.timezone} sources={sources} memberName={props.memberName} actions={props.actions} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
