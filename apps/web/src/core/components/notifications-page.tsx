import { Link, useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useMarkNotificationsRead, useNotifications, useUnreadNotificationCount } from "@fogarr/core/client";
import type { Notification } from "@fogarr/core/contract";
import { failureText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";

function NotificationItem({ item, onRead, busy }: { item: Notification; onRead(id: string): void; busy: boolean }) {
  const t = useTranslations();
  const format = useFormatter();
  const router = useRouter();
  const unread = item.readAt === null;

  // El destino es una ruta de la propia web (`/h/{id}/…` o `/account/…`) que compone el servidor: se abre
  // sin recargar la página y, de paso, la notificación queda leída.
  function open(event: MouseEvent<HTMLAnchorElement>): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0 || !item.path) return;
    event.preventDefault();
    if (unread) onRead(item.id);
    router.history.push(item.path);
  }

  return (
    <li
      className="flex items-start gap-3 rounded-card border border-border bg-surface p-3"
      data-notification={item.id}
      data-type={item.type}
      data-read={unread ? "false" : "true"}
    >
      <span className={unread ? "mt-2 size-2 shrink-0 rounded-full bg-primary" : "mt-2 size-2 shrink-0"} aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className={unread ? "font-semibold" : "font-medium text-muted"}>
          {item.path ? (
            <a href={item.path} onClick={open} className="-my-3 inline-block py-3 hover:underline">
              {item.title}
            </a>
          ) : (
            item.title
          )}
          {unread ? <span className="sr-only"> ({t("core.notifications.unread")})</span> : null}
        </p>
        {item.body ? <p className="text-sm">{item.body}</p> : null}
        <time className="text-xs text-muted" dateTime={item.createdAt}>
          {format.dateTime(new Date(item.createdAt), { dateStyle: "medium", timeStyle: "short" })}
        </time>
      </div>
      {unread ? (
        <Button variant="ghost" onClick={() => onRead(item.id)} disabled={busy} aria-label={t("core.notifications.markRead")} title={t("core.notifications.markRead")}>
          <Icon name="Check" />
        </Button>
      ) : null}
    </li>
  );
}

/**
 * Bandeja de notificaciones del hogar (RF-NUC-90): las mías, de la más reciente a la más
 * antigua, con «Marcar todo como leído». El texto llega ya traducido del servidor.
 */
export function NotificationsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const list = useNotifications(household.id);
  const unread = useUnreadNotificationCount(household.id);
  const mark = useMarkNotificationsRead();
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const unreadCount = unread.data?.count ?? 0;

  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="notifications">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">{t("core.notifications.title")}</h1>
        <Button
          variant="secondary"
          onClick={() => mark.mutate({ householdId: household.id })}
          disabled={mark.isPending || unreadCount === 0}
          data-testid="notifications-mark-all"
        >
          <Icon name="Check" />
          {t("core.notifications.markAllRead")}
        </Button>
      </header>
      {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {list.isError ? (
        <>
          <p role="alert" className="text-sm text-danger">
            {failureText(list.error, t)}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void list.refetch()}>
            {t("common.retry")}
          </Button>
        </>
      ) : null}
      {mark.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(mark.error, t)}
        </p>
      ) : null}
      {list.isSuccess && items.length === 0 ? (
        <div className="flex flex-col gap-1 rounded-card border border-border bg-surface p-4" data-testid="notifications-empty">
          <p className="font-medium">{t("core.notifications.empty")}</p>
          <p className="text-sm text-muted">{t("core.notifications.emptyHint")}</p>
        </div>
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="notifications-list">
          {items.map((item) => (
            <NotificationItem key={item.id} item={item} busy={mark.isPending} onRead={(id) => mark.mutate({ householdId: household.id, ids: [id] })} />
          ))}
        </ul>
      ) : null}
      {list.hasNextPage ? (
        <Button variant="secondary" className="self-start" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          {t("core.notifications.loadMore")}
        </Button>
      ) : null}
      <Button asChild variant="ghost" className="self-start">
        <Link to="/account/notifications" data-testid="notifications-choose">
          <Icon name="Settings" />
          {t("core.notifications.choose")}
        </Link>
      </Button>
      <p className="text-xs text-muted">{t("core.notifications.retention")}</p>
    </div>
  );
}
