import { useFormatter, useTranslations } from "use-intl";
import { useActivity } from "@fogarr/core/client";
import type { WidgetProps } from "@/core/household";
import { Card } from "@/ui";
import { ActivityEntryRow } from "./activity-entry";
import { activityRefs } from "./activity-view";
import { InternalLink } from "./internal-link";
import { WidgetError, WidgetLoading } from "./widget-frame";

/** Entradas que enseña el widget (RF-NUC-64 a). */
export const ACTIVITY_WIDGET_ENTRIES = 5;

/**
 * Widget del núcleo «Actividad reciente» (RF-NUC-64 a): las cinco últimas entradas de la
 * actividad del hogar. El resumen llega ya traducido; cuando la entrada se refiere a una
 * entidad que el miembro puede ver (RF-NUC-164), el resumen enlaza a ella.
 */
export function ActivityWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const format = useFormatter();
  const activity = useActivity(householdId, { limit: ACTIVITY_WIDGET_ENTRIES });

  if (activity.isPending) return <WidgetLoading title={title} />;
  if (activity.isError) return <WidgetError title={title} onRetry={() => void activity.refetch()} />;

  const items = activity.data.items.slice(0, ACTIVITY_WIDGET_ENTRIES);
  const refs = activityRefs(items);
  return (
    <Card title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-muted" data-testid="activity-empty">
          {t("core.dashboard.activityEmpty")}
        </p>
      ) : (
        <>
          <ul className="flex flex-col gap-3" data-testid="activity-list">
            {items.map((item) => (
              <ActivityEntryRow key={item.id} householdId={householdId} entry={item} refs={refs} when={format.dateTime(new Date(item.createdAt), { dateStyle: "medium", timeStyle: "short" })} />
            ))}
          </ul>
          <InternalLink href={`/h/${householdId}/activity`} className="inline-flex min-h-11 items-center self-start text-sm text-primary underline-offset-2 hover:underline" data-testid="activity-open-all">
            {t("core.activityPage.openAll")}
          </InternalLink>
        </>
      )}
    </Card>
  );
}
