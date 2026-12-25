import { Link, useLocation, useMatches } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { can, currentNavItem, moduleNavigation, navigationLayout, visibleNavigation, type HouseholdView, type ModuleNavItem, type WebRegistry } from "@/core/household";
import { Button, Icon } from "@/ui";
import { cn } from "@/ui/cn";
import { AppHeader } from "./app-header";
import { HouseholdSearch } from "./household-search";
import { MoreSheet } from "./more-sheet";
import { NotificationBell } from "./notification-bell";
import { OfflineBanner } from "./offline-banner";
import { QuickActionsSheet, useQuickActions } from "./quick-actions";

const sideLinkClass =
  "flex min-h-11 items-center gap-2 rounded-card px-3 text-sm whitespace-nowrap text-muted hover:bg-surface hover:text-text data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-primary";

const barLinkClass =
  "flex min-h-14 w-full min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-xs text-muted hover:text-text data-[status=active]:font-medium data-[status=active]:text-primary";

const sheetLinkClass =
  "flex min-h-11 items-center gap-3 rounded-card px-3 text-sm text-text hover:bg-background data-[status=active]:font-medium data-[status=active]:text-primary";

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** La página ocupa toda la pantalla: la carcasa del hogar no pinta ni la cabecera ni la navegación. */
    fullScreen?: boolean;
  }
}

/**
 * Carcasa de un hogar: cabecera con el hogar abierto (que lleva al selector, RF-NUC-23), el
 * buscador y la campana de notificaciones (RF-NUC-63), el contenido de la ruta y la navegación GENERADA
 * desde el registro de módulos (RF-NUC-62; un módulo nuevo aparece aquí sin tocar este
 * fichero), en dos formas que elige la hoja de estilos, sin JavaScript:
 *
 * - escritorio (≥ 1024 px): barra lateral con «Inicio», los módulos (y, debajo del que está abierto,
 *   sus apartados), «Calendario», «Recordatorios», «Contactos», «Documentos», «Actividad» y «Ajustes»;
 * - por debajo: barra inferior con «Inicio», hasta tres módulos (los que elija el miembro) y «Más», que abre una hoja
 *   con el resto de módulos, los apartados de TODOS (bajo el nombre de su módulo, también si este
 *   está en la barra), «Calendario», «Recordatorios», «Contactos», «Documentos», «Actividad» y «Ajustes».
 *
 * El botón «+» (RF-NUC-66) encabeza la barra lateral y, en móvil, va DENTRO de la barra inferior,
 * antes de «Más»: así nunca tapa el contenido.
 *
 * Las dos se calculan con el hogar que la guarda de la ruta vuelve a pedir en cada
 * navegación: activar o desactivar un módulo las cambia en la siguiente.
 *
 * Una ruta con `staticData: { fullScreen: true }` (el modo compra de Listas) se queda sola en la
 * pantalla: la cabecera y la navegación no existen en el documento. Esa página pone su salida.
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
  const pathname = useLocation({ select: (location) => location.pathname });
  const items = visibleNavigation(household, moduleNavigation(registry.descriptors));
  const current = currentNavItem(items, household.id, pathname);
  const { sidebar, bar, more } = navigationLayout(items, { chosen: household.preferences?.bar, openModule: current?.moduleId ?? null });
  // El enrutador marca con `aria-current` todo enlace que contiene la ruta: en un apartado, su
  // módulo solo lo haría si la ruta fuera exactamente la suya, así que queda marcado uno.
  const onlyCurrent = (item: ModuleNavItem) => ({ exact: item.id !== current?.id });
  const params = { householdId: household.id };
  const sheetLink = (item: ModuleNavItem, className: string, id?: string) => (
    <Link id={id} to={item.to} params={params} activeOptions={onlyCurrent(item)} className={className} onClick={closeMore} data-module={item.moduleId} data-nav={item.id} data-placement={item.placement}>
      <Icon name={item.icon} />
      {t(item.labelKey)}
    </Link>
  );
  const seesReminders = can(household, "core.calendar.read");
  const seesContacts = can(household, "core.contact.read");
  const seesDocuments = can(household, "core.document.read");
  const seesActivity = can(household, "core.activity.read");
  // Cada hoja recuerda en qué ruta se abrió: al navegar (también con «atrás») deja de
  // estar abierta sin necesidad de un efecto.
  const [moreOpenAt, setMoreOpenAt] = useState<string | null>(null);
  const moreOpen = moreOpenAt === pathname;
  const closeMore = () => setMoreOpenAt(null);
  const quickActions = useQuickActions(household, registry.descriptors);
  const [quickOpenAt, setQuickOpenAt] = useState<string | null>(null);
  const quickOpen = quickOpenAt === pathname;
  const openQuick = () => setQuickOpenAt(pathname);
  const fullScreen = useMatches({ select: (matches) => matches.some((match) => match.staticData.fullScreen === true) });

  if (fullScreen) {
    return (
      <div className="mx-auto flex h-dvh max-w-2xl flex-col">
        <OfflineBanner />
        <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <OfflineBanner />
      <AppHeader>
        <Link
          to="/households"
          aria-label={t("core.household.switch")}
          title={t("core.household.switch")}
          className="flex min-h-11 min-w-0 items-center gap-2 rounded-card px-3 text-sm text-muted hover:bg-surface hover:text-text"
        >
          {household.icon ? <span aria-hidden="true" className="shrink-0">{household.icon}</span> : null}
          <span className="min-w-0 truncate" title={household.name} data-testid="household-name">
            {household.name}
          </span>
          <Icon name="ArrowLeftRight" className="shrink-0" />
        </Link>
        <HouseholdSearch household={household} descriptors={registry.descriptors} />
        <NotificationBell householdId={household.id} />
      </AppHeader>
      {household.status === "ARCHIVED" ? (
        <p className="border-b border-border bg-surface px-4 py-2 text-sm text-muted" data-testid="archived-notice">
          {t("core.household.archivedNotice")}
        </p>
      ) : null}
      {/* Franja de estado de RF-NUC-63: «saldando cuentas» solo cambia lo que admite Gastos. */}
      {household.status === "SETTLING" ? (
        <p className="border-b border-border bg-surface px-4 py-2 text-sm text-muted" data-testid="settling-notice">
          {t("core.household.settlingNotice")}
        </p>
      ) : null}
      <div className="flex flex-1 flex-col lg:flex-row">
        <nav aria-label={t("core.nav.modules")} className="hidden w-56 shrink-0 border-r border-border p-2 lg:block" data-testid="nav-sidebar">
          {quickActions.length > 0 ? (
            <Button className="mb-2 w-full" aria-haspopup="dialog" aria-expanded={quickOpen} onClick={openQuick} data-testid="nav-quick-sidebar">
              <Icon name="Plus" />
              {t("core.nav.quickActions")}
            </Button>
          ) : null}
          <ul className="flex flex-col gap-1">
            <li>
              <Link to="/h/$householdId" params={params} activeOptions={{ exact: true }} className={sideLinkClass}>
                <Icon name="House" />
                {t("core.nav.home")}
              </Link>
            </li>
            {sidebar.map((item) => (
              <li key={item.id}>
                <Link to={item.to} params={params} activeOptions={onlyCurrent(item)} className={cn(sideLinkClass, item.placement === "secondary" && "ml-3 px-2")} data-module={item.moduleId} data-nav={item.id} data-placement={item.placement}>
                  <Icon name={item.icon} />
                  {t(item.labelKey)}
                </Link>
              </li>
            ))}
            {seesReminders ? (
              <li>
                <Link to="/h/$householdId/calendar" params={params} className={sideLinkClass} data-testid="nav-calendar">
                  <Icon name="Calendar" />
                  {t("core.nav.calendar")}
                </Link>
              </li>
            ) : null}
            {seesReminders ? (
              <li>
                <Link to="/h/$householdId/reminders" params={params} className={sideLinkClass} data-testid="nav-reminders">
                  <Icon name="CalendarClock" />
                  {t("core.nav.reminders")}
                </Link>
              </li>
            ) : null}
            {seesContacts ? (
              <li>
                <Link to="/h/$householdId/contacts" params={params} className={sideLinkClass} data-testid="nav-contacts">
                  <Icon name="Contact" />
                  {t("core.nav.contacts")}
                </Link>
              </li>
            ) : null}
            {seesDocuments ? (
              <li>
                <Link to="/h/$householdId/documents" params={params} className={sideLinkClass} data-testid="nav-documents">
                  <Icon name="FileText" />
                  {t("core.nav.documents")}
                </Link>
              </li>
            ) : null}
            {seesActivity ? (
              <li>
                <Link to="/h/$householdId/activity" params={params} className={sideLinkClass} data-testid="nav-activity">
                  <Icon name="History" />
                  {t("core.nav.activity")}
                </Link>
              </li>
            ) : null}
            <li>
              <Link to="/h/$householdId/settings" params={params} className={sideLinkClass} data-testid="nav-settings">
                <Icon name="Settings" />
                {t("core.nav.settings")}
              </Link>
            </li>
          </ul>
        </nav>
        {/* El margen inferior deja sitio a la barra fija en móvil. */}
        <main className="min-w-0 flex-1 p-4 pb-24 lg:pb-4">{children}</main>
      </div>
      <nav
        aria-label={t("core.nav.modules")}
        className="fixed inset-x-0 bottom-0 z-10 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
        data-testid="nav-bottom"
      >
        <ul className="mx-auto flex max-w-lg">
          <li className="min-w-0 flex-1">
            <Link to="/h/$householdId" params={params} activeOptions={{ exact: true }} className={barLinkClass}>
              <Icon name="House" />
              <span className="max-w-full truncate">{t("core.nav.home")}</span>
            </Link>
          </li>
          {bar.map((item) => (
            <li key={item.id} className="min-w-0 flex-1">
              <Link to={item.to} params={params} className={barLinkClass} data-module={item.moduleId} data-nav={item.id} data-placement={item.placement}>
                <Icon name={item.icon} />
                <span className="max-w-full truncate">{t(item.labelKey)}</span>
              </Link>
            </li>
          ))}
          {quickActions.length > 0 ? (
            <li className="w-12 shrink-0">
              <button
                type="button"
                className="flex min-h-14 w-full items-center justify-center"
                aria-label={t("core.nav.quickActions")}
                title={t("core.nav.quickActions")}
                aria-haspopup="dialog"
                aria-expanded={quickOpen}
                onClick={openQuick}
                data-testid="nav-quick"
              >
                <span className="flex size-10 items-center justify-center rounded-full bg-primary text-on-primary">
                  <Icon name="Plus" />
                </span>
              </button>
            </li>
          ) : null}
          <li className="min-w-0 flex-1">
            <button type="button" className={barLinkClass} aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpenAt(pathname)} data-testid="nav-more">
              <Icon name="Ellipsis" />
              <span className="max-w-full truncate">{t("core.nav.more")}</span>
            </button>
          </li>
        </ul>
      </nav>
      <QuickActionsSheet householdId={household.id} actions={quickActions} open={quickOpen} onClose={() => setQuickOpenAt(null)} linkClass={sheetLinkClass} />
      <MoreSheet open={moreOpen} onClose={closeMore}>
        <ul className="flex flex-col gap-1">
          {more.map(({ moduleId, link, sections }) => (
            <li key={moduleId}>
              {link ? (
                sheetLink(link, sheetLinkClass, `more-module-${moduleId}`)
              ) : (
                // Su enlace está en la barra: aquí solo dice de quién son los apartados.
                <p id={`more-module-${moduleId}`} className="px-3 pt-2 pb-1 text-sm font-medium text-muted">
                  {t(registry.get(moduleId)?.descriptor.nameKey ?? moduleId)}
                </p>
              )}
              {sections.length > 0 ? (
                <ul aria-labelledby={`more-module-${moduleId}`} className="ml-3 flex flex-col gap-1">
                  {sections.map((item) => (
                    <li key={item.id}>{sheetLink(item, sheetLinkClass)}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
          {seesReminders ? (
            <li>
              <Link to="/h/$householdId/calendar" params={params} className={sheetLinkClass} onClick={closeMore} data-testid="more-calendar">
                <Icon name="Calendar" />
                {t("core.nav.calendar")}
              </Link>
            </li>
          ) : null}
          {seesReminders ? (
            <li>
              <Link to="/h/$householdId/reminders" params={params} className={sheetLinkClass} onClick={closeMore} data-testid="more-reminders">
                <Icon name="CalendarClock" />
                {t("core.nav.reminders")}
              </Link>
            </li>
          ) : null}
          {seesContacts ? (
            <li>
              <Link to="/h/$householdId/contacts" params={params} className={sheetLinkClass} onClick={closeMore} data-testid="more-contacts">
                <Icon name="Contact" />
                {t("core.nav.contacts")}
              </Link>
            </li>
          ) : null}
          {seesDocuments ? (
            <li>
              <Link to="/h/$householdId/documents" params={params} className={sheetLinkClass} onClick={closeMore} data-testid="more-documents">
                <Icon name="FileText" />
                {t("core.nav.documents")}
              </Link>
            </li>
          ) : null}
          {seesActivity ? (
            <li>
              <Link to="/h/$householdId/activity" params={params} className={sheetLinkClass} onClick={closeMore} data-testid="more-activity">
                <Icon name="History" />
                {t("core.nav.activity")}
              </Link>
            </li>
          ) : null}
          <li>
            <Link to="/h/$householdId/settings" params={params} className={sheetLinkClass} onClick={closeMore} data-testid="more-settings">
              <Icon name="Settings" />
              {t("core.nav.settings")}
            </Link>
          </li>
        </ul>
      </MoreSheet>
    </div>
  );
}
