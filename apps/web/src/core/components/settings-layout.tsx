import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { can, type HouseholdView } from "@/core/household";
import { canSeeInvites } from "./settings-invites-page";

const tabClass =
  "flex min-h-11 items-center rounded-card px-3 text-sm whitespace-nowrap text-muted hover:bg-surface hover:text-text data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-primary";

/**
 * Ajustes del hogar (RF-NUC-67): secciones según los permisos del miembro. Una sección sin
 * permiso no aparece aquí, y su URL directa es «no encontrado» (lo decide la guarda de su ruta).
 */
export function SettingsLayout({ household, children }: { household: HouseholdView; children: ReactNode }) {
  const t = useTranslations();
  const params = { householdId: household.id };
  return (
    <div className="flex flex-col gap-4" data-testid="settings">
      <h1 className="text-xl font-bold">{t("core.settings.title")}</h1>
      <nav aria-label={t("core.settings.sections")}>
        <ul className="flex gap-1 overflow-x-auto">
          <li>
            <Link to="/h/$householdId/settings" params={params} activeOptions={{ exact: true }} className={tabClass}>
              {t("core.settings.general")}
            </Link>
          </li>
          <li>
            <Link to="/h/$householdId/settings/members" params={params} className={tabClass}>
              {t("core.settings.members")}
            </Link>
          </li>
          {canSeeInvites(household) ? (
            <li>
              <Link to="/h/$householdId/settings/invites" params={params} className={tabClass}>
                {t("core.settings.invites")}
              </Link>
            </li>
          ) : null}
          {can(household, "core.household.manageModules") ? (
            <li>
              <Link to="/h/$householdId/settings/modules" params={params} className={tabClass}>
                {t("core.settings.modules")}
              </Link>
            </li>
          ) : null}
          {can(household, "core.calendar.read") ? (
            <li>
              <Link to="/h/$householdId/settings/calendar" params={params} className={tabClass} data-testid="settings-calendar-tab">
                {t("core.settings.calendar")}
              </Link>
            </li>
          ) : null}
          {can(household, "core.household.export") ? (
            <li>
              <Link to="/h/$householdId/settings/export" params={params} className={tabClass}>
                {t("core.settings.export")}
              </Link>
            </li>
          ) : null}
          <li>
            <Link to="/h/$householdId/settings/danger" params={params} className={tabClass}>
              {t("core.settings.danger")}
            </Link>
          </li>
        </ul>
      </nav>
      {children}
    </div>
  );
}
