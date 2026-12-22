import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useUnreadNotificationCount } from "@fogarr/core/client";
import { Icon } from "@/ui";

/**
 * Campana de la cabecera (RF-NUC-63): lleva a la bandeja del hogar abierto y enseña cuántas
 * notificaciones mías están sin leer en él. Sin tiempo real: el contador se vuelve a pedir
 * cada minuto y al volver a la ventana.
 */
export function NotificationBell({ householdId }: { householdId: string }) {
  const t = useTranslations();
  const { data } = useUnreadNotificationCount(householdId);
  const count = data?.count ?? 0;
  const label = count > 0 ? t("core.notifications.openUnread", { count }) : t("core.notifications.open");
  return (
    <Link
      to="/h/$householdId/notifications"
      params={{ householdId }}
      aria-label={label}
      title={label}
      className="flex min-h-11 shrink-0 items-center rounded-card px-3 text-sm text-muted hover:bg-surface hover:text-text data-[status=active]:text-primary"
      data-testid="nav-notifications"
    >
      <span className="relative flex">
        <Icon name="Bell" />
        {count > 0 ? (
          <span
            aria-hidden="true"
            className="absolute -top-2 -right-3 min-w-5 rounded-full bg-danger px-1 text-center text-xs leading-5 font-semibold text-on-primary"
            data-testid="notifications-unread"
          >
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </span>
    </Link>
  );
}
