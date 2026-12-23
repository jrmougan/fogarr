import { useLocale, useTranslations } from "use-intl";
import { useActivityPages, useMembers } from "@fogarr/core/client";
import { isModuleId, type OwnerId } from "@fogarr/core/kernel";
import { addToPlainDate, formatPlainDate, toPlainTime, type PlainDate } from "@fogarr/core/lib/dates";
import { failureText } from "@/core/api";
import type { HouseholdView, WebRegistry } from "@/core/household";
import { Button, SelectField } from "@/ui";
import { ActivityEntryRow } from "./activity-entry";
import { activityRefs, groupActivityByDay, type ActivitySearch } from "./activity-view";
import { useToday } from "./use-today";

/**
 * Módulos por los que se puede filtrar: los activos de los que el miembro tiene algún permiso y
 * los desactivados, cuya actividad se sigue viendo (RF-NUC-111). Los de otros los calla el servidor.
 */
function useModuleOptions(household: HouseholdView, registry: Pick<WebRegistry, "descriptors">): Array<{ value: OwnerId; label: string }> {
  const t = useTranslations();
  const active = registry.descriptors
    .filter(({ id }) => household.modules.includes(id) && household.permissions.some((permission) => permission.startsWith(`${id}.`)))
    .map((descriptor) => ({ value: descriptor.id, label: t(descriptor.nameKey) }));
  const inactive = (household.inactiveModules ?? []).flatMap(({ id, name }) => (isModuleId(id) ? [{ value: id, label: t("core.activityPage.filter.inactive", { name }) }] : []));
  return [{ value: "core", label: t("core.activityPage.filter.core") }, ...active, ...inactive];
}

/** «Hoy», «Ayer» o «viernes, 18 de diciembre de 2026». */
function useDayTitle(today: PlainDate): (day: PlainDate) => string {
  const t = useTranslations();
  const locale = useLocale();
  return (day) => {
    if (day === today) return t("core.activityPage.today");
    if (day === addToPlainDate(today, { days: -1 })) return t("core.activityPage.yesterday");
    return formatPlainDate(day, locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  };
}

/** Actividad del hogar (RF-NUC-111): cronología por días, con filtros por módulo y persona que viven en la URL. */
export function ActivityPage({
  household,
  registry,
  search,
  onSearch,
}: {
  household: HouseholdView;
  registry: Pick<WebRegistry, "descriptors">;
  search: ActivitySearch;
  onSearch(next: ActivitySearch): void;
}) {
  const t = useTranslations();
  const dayTitle = useDayTitle(useToday(household.timezone));
  const modules = useModuleOptions(household, registry);
  // Un módulo que no se puede elegir no filtra: el desplegable diría «Todos» con la lista vacía.
  const module = modules.find((option) => option.value === search.module)?.value;
  const { member } = search;
  const members = useMembers(household.id, { includeInactive: true });
  const people = (members.data?.items ?? []).map((person) => ({ value: person.id, label: person.displayName }));
  const activity = useActivityPages(household.id, { ...(module ? { module } : {}), ...(member ? { member } : {}) });
  const rows = (activity.data?.pages ?? []).flatMap((page) => {
    const refs = activityRefs(page.items);
    return page.items.map((entry) => ({ entry, refs }));
  });
  const days = groupActivityByDay(rows, (row) => row.entry.createdAt, household.timezone);
  const filtered = Boolean(module ?? member);

  function change(next: { module?: string; member?: string }): void {
    const merged = { module: module ?? "", member: member ?? "", ...next };
    const owner = modules.find((option) => option.value === merged.module)?.value;
    onSearch({ ...(owner ? { module: owner } : {}), ...(merged.member ? { member: merged.member } : {}) });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="activity-page">
      <h1 className="text-xl font-bold">{t("core.activityPage.title")}</h1>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label={t("core.activityPage.filter.module")}
          value={module ?? ""}
          options={[{ value: "", label: t("core.activityPage.filter.allModules") }, ...modules]}
          onChange={(event) => change({ module: event.target.value })}
        />
        <SelectField
          label={t("core.activityPage.filter.member")}
          value={member ?? ""}
          options={[
            { value: "", label: t("core.activityPage.filter.allMembers") },
            ...people,
            // Que se vea qué filtro está puesto aunque la persona no esté en la lista (o aún cargue).
            ...(member && !people.some((person) => person.value === member) ? [{ value: member, label: members.isPending ? t("common.loading") : t("core.member.former") }] : []),
          ]}
          onChange={(event) => change({ member: event.target.value })}
        />
      </div>
      {activity.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {activity.isSuccess && rows.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-card border border-border bg-surface p-4 text-sm" data-testid="activity-page-empty">
          <p>{t(filtered ? "core.activityPage.emptyFiltered" : "core.activityPage.empty")}</p>
          {filtered ? (
            <Button variant="secondary" onClick={() => onSearch({})}>
              {t("core.activityPage.filter.clear")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {days.map(({ day, items }) => (
        <section key={day} className="flex flex-col gap-2" data-testid="activity-day" data-day={day}>
          <h2 className="text-sm font-semibold text-muted first-letter:uppercase">{dayTitle(day)}</h2>
          <ul className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
            {items.map(({ entry, refs }) => (
              <ActivityEntryRow key={entry.id} householdId={household.id} entry={entry} refs={refs} when={toPlainTime(new Date(entry.createdAt), household.timezone)} />
            ))}
          </ul>
        </section>
      ))}
      {activity.isError ? (
        <>
          <p role="alert" className="text-sm text-danger">
            {failureText(activity.error, t)}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void (activity.isFetchNextPageError ? activity.fetchNextPage() : activity.refetch())}>
            {t("common.retry")}
          </Button>
        </>
      ) : null}
      {activity.hasNextPage && !activity.isError ? (
        <Button variant="secondary" className="self-center" onClick={() => void activity.fetchNextPage()} disabled={activity.isFetchingNextPage} data-testid="activity-load-more">
          {t("core.activityPage.loadMore")}
        </Button>
      ) : null}
    </div>
  );
}
