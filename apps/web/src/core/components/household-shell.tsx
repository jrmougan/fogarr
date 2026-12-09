import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { moduleNavigation, visibleNavigation, type HouseholdView, type WebRegistry } from "@/core/household";
import { Icon } from "@/ui";
import { AppHeader } from "./app-header";
import { NotificationBell } from "./notification-bell";
import { OfflineBanner } from "./offline-banner";

const linkClass =
  "flex min-h-11 items-center gap-2 rounded-card px-3 text-sm whitespace-nowrap text-muted hover:bg-surface hover:text-text data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-primary";

/**
 * Carcasa de un hogar: cabecera con el hogar abierto (que lleva al selector, RF-NUC-23) y la campana
 * de notificaciones con su contador (RF-NUC-63),
 * navegación GENERADA desde el registro de módulos (un módulo nuevo aparece aquí sin tocar
 * este fichero) y el contenido de la ruta.
 */
export function HouseholdShell({
  household,
  registry,
  children,
}: {
  household: HouseholdView;
  registry: WebRegistry;
  children: ReactNode;
}) {
  const t = useTranslations();
  const items = visibleNavigation(household, moduleNavigation(registry.descriptors));
  const params = { householdId: household.id };

  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <OfflineBanner />
      <AppHeader>
        <Link
          to="/households"
          aria-label={t("core.household.switch")}
          title={t("core.household.switch")}
          className="flex min-h-11 items-center gap-2 rounded-card px-3 text-sm text-muted hover:bg-surface hover:text-text"
        >
          {household.icon ? <span aria-hidden="true">{household.icon}</span> : null}
          <span data-testid="household-name">{household.name}</span>
          <Icon name="ArrowLeftRight" />
        </Link>
        <NotificationBell householdId={household.id} />
      </AppHeader>
      {household.status === "ARCHIVED" ? (
        <p className="border-b border-border bg-surface px-4 py-2 text-sm text-muted" data-testid="archived-notice">
          {t("core.household.archivedNotice")}
        </p>
      ) : null}
      <div className="flex flex-1 flex-col md:flex-row">
        <nav aria-label={t("core.nav.modules")} className="border-b border-border p-2 md:w-56 md:border-r md:border-b-0">
          <ul className="flex gap-1 overflow-x-auto md:flex-col">
            <li>
              <Link to="/h/$householdId" params={params} activeOptions={{ exact: true }} className={linkClass}>
                <Icon name="House" />
                {t("core.nav.home")}
              </Link>
            </li>
            {items.map((item) => (
              <li key={item.moduleId}>
                <Link to={item.to} params={params} className={linkClass} data-module={item.moduleId}>
                  <Icon name={item.icon} />
                  {t(item.labelKey)}
                </Link>
              </li>
            ))}
            <li>
              <Link to="/h/$householdId/settings" params={params} className={linkClass} data-testid="nav-settings">
                <Icon name="Settings" />
                {t("core.nav.settings")}
              </Link>
            </li>
          </ul>
        </nav>
        <main className="flex-1 p-4">{children}</main>
      </div>
    </div>
  );
}
