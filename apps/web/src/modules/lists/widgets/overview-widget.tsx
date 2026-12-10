import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useLists } from "@fogarr/module-lists/client/use-lists";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card, Icon } from "@/ui";

/** Listas que enseña el widget. */
const OVERVIEW_LISTS = 5;

/**
 * Widget «Listas» del panel: las primeras listas que ve el miembro, con sus pendientes. Las
 * privadas de otros no llegan: el índice ya las excluye en el servidor (RF-LIS-02 CA1).
 */
export function ListsOverviewWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const lists = useLists(householdId);
  if (lists.isPending) return <WidgetLoading title={title} />;
  if (lists.isError) return <WidgetError title={title} onRetry={() => void lists.refetch()} />;
  const items = lists.data.items.slice(0, OVERVIEW_LISTS);

  return (
    <Card title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{t("lists.widgets.overview.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="widget-lists">
          {items.map((list) => {
            const pending = list.itemCount - list.checkedCount;
            return (
              <li key={list.id}>
                <Link to="/h/$householdId/lists/$listId" params={{ householdId, listId: list.id }} className="flex items-center gap-2 text-sm hover:underline">
                  <Icon name={list.icon ?? capabilitiesOf(list.type).icon} size={16} className="shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{list.name}</span>
                  <span className="shrink-0 text-muted tabular-nums">{pending > 0 ? t("lists.widgets.overview.pending", { count: pending }) : t("lists.widgets.overview.done")}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <Link to="/h/$householdId/lists" params={{ householdId }} className="self-start text-sm text-primary hover:underline">
        {t("lists.widgets.overview.open")}
      </Link>
    </Card>
  );
}
