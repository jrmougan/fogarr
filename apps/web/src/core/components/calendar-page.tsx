import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useCoreApi, useMembers } from "@fogarr/core/client";
import { calendarSourcesFromSearch, monthOf, type CalendarSearch } from "@fogarr/core/kernel";
import { can, type HouseholdView, type WebRegistry } from "@/core/household";
import { Button, Icon } from "@/ui";
import { CalendarAgenda, type CalendarViewProps } from "./calendar-agenda";
import { CalendarFilters } from "./calendar-filters";
import { CalendarMonth } from "./calendar-month";
import { calendarSources } from "./calendar-sources";
import { useReminderActions } from "./use-reminder-actions";
import { useToday } from "./use-today";

/**
 * Agenda del hogar (`/h/{id}/calendar`, RF-NUC-100 a RF-NUC-104): pestañas Agenda y Mes,
 * filtros por fuente y «Solo lo mío» (en la URL: se conservan al recargar o compartir),
 * acciones sobre los recordatorios y «Nuevo recordatorio».
 */
export function CalendarPage({
  household,
  registry,
  search,
  onSearch,
}: {
  household: HouseholdView;
  registry: Pick<WebRegistry, "descriptors">;
  search: CalendarSearch;
  onSearch(next: CalendarSearch): void;
}) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const members = useMembers(household.id, { includeInactive: true });
  const api = useCoreApi();
  const queryClient = useQueryClient();
  // Al acertar, las mutaciones ya invalidan la agenda; tras un 404 o un 409 (otra persona lo
  // cerró o lo borró) se vuelve a leer aquí.
  const run = useReminderActions(household, () => void queryClient.invalidateQueries({ queryKey: api.calendar.key() }));
  const archived = household.status === "ARCHIVED";
  const sources = calendarSources(household, registry);
  const available = sources.map((source) => source.id);
  const modules = calendarSourcesFromSearch(search.modules).filter((source) => available.includes(source));
  const mine = search.mine === "yes";
  const view = search.view ?? "agenda";

  const memberName = (memberId: string) =>
    members.data?.items.find((member) => member.id === memberId)?.displayName ?? (members.isSuccess ? t("core.reminders.formerMember") : "…");
  const props: CalendarViewProps = {
    householdId: household.id,
    timezone: household.timezone,
    today,
    sources,
    modules,
    member: mine ? household.member.id : null,
    memberName,
    actions: { run, enabled: !archived && can(household, "core.reminder.complete") },
    filtered: modules.length > 0 || mine,
  };
  const set = (patch: Partial<Record<keyof CalendarSearch, string | undefined>>) => {
    const next: Record<string, string | undefined> = { ...search, ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    onSearch(next as CalendarSearch);
  };

  return (
    <div className="flex max-w-3xl flex-col gap-4" data-testid="calendar">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">{t("core.calendar.title")}</h1>
        {!archived && can(household, "core.reminder.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/reminders/new" params={{ householdId: household.id }} data-testid="calendar-new-reminder">
              <Icon name="Plus" />
              {t("core.reminders.new")}
            </Link>
          </Button>
        ) : null}
      </header>
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{t("core.calendar.view.label")}</legend>
        {(["agenda", "month"] as const).map((option) => (
          <Button
            key={option}
            variant={option === view ? "primary" : "secondary"}
            aria-pressed={option === view}
            onClick={() => set({ view: option === "month" ? "month" : undefined, month: undefined, day: undefined })}
            data-testid={`calendar-view-${option}`}
          >
            {t(`core.calendar.view.${option}`)}
          </Button>
        ))}
      </fieldset>
      <CalendarFilters
        sources={sources}
        selected={modules}
        mine={mine}
        onSources={(next) => set({ modules: next })}
        onMine={(next) => set({ mine: next ? "yes" : undefined })}
      />
      {archived ? (
        <p className="rounded-card border border-border bg-surface p-4 text-sm" data-testid="calendar-archived">
          {t("core.calendar.archived")}
        </p>
      ) : null}
      {run.feedback}
      {view === "month" ? (
        <CalendarMonth
          {...props}
          month={search.month ?? monthOf(today)}
          day={search.day ?? null}
          onNavigate={(next) => set({ month: next.month === monthOf(today) && !next.day ? undefined : next.month, day: next.day })}
        />
      ) : (
        <CalendarAgenda {...props} />
      )}
    </div>
  );
}
