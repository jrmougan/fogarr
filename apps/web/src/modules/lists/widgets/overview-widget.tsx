import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useLists } from "@fogarr/module-lists/client/use-lists";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card, Icon } from "@/ui";

/** Listas que enseña el widget (RF-LIS-30 CA1). */
const OVERVIEW_LISTS = 3;

/**
 * Widget «Listas» del panel (RF-LIS-30 CA1): hasta tres listas con algo pendiente, en el orden del índice, y
 * cuánto tiene asignado quien mira en todas las suyas. Las que no ve no llegan: el índice ya las excluye en el
 * servidor (RF-LIS-02 CA1).
 */
export function ListsOverviewWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const lists = useLists(householdId);
  if (lists.isPending) return <WidgetLoading title={title} />;
  if (lists.isError) return <WidgetError title={title} onRetry={() => void lists.refetch()} />;
  const all = lists.data.items;
  const pending = all.filter((list) => list.itemCount > list.checkedCount);
  const mine = all.reduce((total, list) => total + list.myPendingCount, 0);

  return (
    <Card title={title}>
      {mine > 0 ? (
        <p className="text-sm font-medium" data-testid="widget-lists-mine">
          {t("lists.widgets.overview.mine", { count: mine })}
        </p>
      ) : null}
      {pending.length === 0 ? (
        <p className="text-sm text-muted">{t(all.length === 0 ? "lists.widgets.overview.empty" : "lists.widgets.overview.allDone")}</p>
      ) : (
        <ul className="flex flex-col" data-testid="widget-lists">
          {pending.slice(0, OVERVIEW_LISTS).map((list) => (
            <li key={list.id}>
              <Link to="/h/$householdId/lists/$listId" params={{ householdId, listId: list.id }} className="flex min-h-11 items-center gap-2 text-sm hover:underline">
                <Icon name={list.icon ?? capabilitiesOf(list.type).icon} size={16} className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate">{list.name}</span>
                <span className="shrink-0 text-muted tabular-nums">{t("lists.widgets.overview.pending", { count: list.itemCount - list.checkedCount })}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {pending.length > OVERVIEW_LISTS ? <p className="text-sm text-muted">{t("lists.widgets.overview.more", { count: pending.length - OVERVIEW_LISTS })}</p> : null}
      <Link to="/h/$householdId/lists" params={{ householdId }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
        {t("lists.widgets.overview.open")}
      </Link>
    </Card>
  );
}
