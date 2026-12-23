import { useId, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useActivityPages } from "@fogarr/core/client";
import type { EntityRef } from "@fogarr/core/kernel";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, cn, Icon } from "@/ui";
import { ActivityEntryRow } from "./activity-entry";

/** Entradas por página: la ficha enseña lo último y el resto se pide. */
const TIMELINE_PAGE = 20;

export interface ActivityTimelineProps {
  household: HouseholdView;
  /** La entidad de la ficha: `{ moduleId, entityType, entityId }`, con un tipo de su descriptor. */
  entity: EntityRef;
}

/** Lo que hay dentro al desplegarla: solo entonces se pide. */
function TimelineEntries({ household, entity }: ActivityTimelineProps) {
  const t = useTranslations();
  const format = useFormatter();
  const activity = useActivityPages(household.id, { ref: entity, limit: TIMELINE_PAGE });
  const items = activity.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      {activity.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {activity.isSuccess && items.length === 0 ? (
        <p className="text-sm text-muted" data-testid="entity-activity-empty">
          {t("core.activityPage.timeline.empty")}
        </p>
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-3" data-testid="entity-activity">
          {items.map((entry) => (
            <ActivityEntryRow
              key={entry.id}
              householdId={household.id}
              entry={entry}
              showChanges
              when={format.dateTime(new Date(entry.createdAt), { dateStyle: "medium", timeStyle: "short", timeZone: household.timezone })}
            />
          ))}
        </ul>
      ) : null}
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
        <Button variant="secondary" className="self-start" onClick={() => void activity.fetchNextPage()} disabled={activity.isFetchingNextPage} data-testid="entity-activity-more">
          {t("core.activityPage.loadMore")}
        </Button>
      ) : null}
    </>
  );
}

/**
 * Historial de una entidad en su ficha (RF-NUC-112): quién la cambió, cuándo y qué, con el antes
 * y el después de cada campo. Plegado por defecto; sin `core.activity.read` no se pinta.
 */
export function ActivityTimeline({ household, entity }: ActivityTimelineProps) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (!can(household, "core.activity.read")) return null;
  return (
    <section className="rounded-card border border-border bg-surface" data-testid="entity-timeline">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
          className="flex min-h-11 w-full items-center gap-2 rounded-card px-4 text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-primary"
          data-testid="entity-timeline-toggle"
        >
          <Icon name="ChevronRight" size={16} className={cn("shrink-0 text-muted", open && "rotate-90")} />
          {t("core.activityPage.timeline.title")}
        </button>
      </h2>
      <div id={panelId} hidden={!open} className="px-4 pb-4">
        {open ? (
          <div className="flex flex-col gap-3">
            <TimelineEntries household={household} entity={entity} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
