import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { keepActiveInView } from "@/ui";
import { AdminLink } from "./admin-link";
import { AppHeader } from "./app-header";
import { OfflineBanner } from "./offline-banner";

const tabClass =
  "flex min-h-11 items-center rounded-card px-3 text-sm whitespace-nowrap text-muted hover:bg-surface hover:text-text data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-primary";

/**
 * Ajustes de la cuenta (RF-NUC-67, `/account`): «Perfil», «Seguridad» (desde ahí se borra la
 * cuenta), «Historial», «Notificaciones», «Dispositivos» y «Claves de API».
 */
export function AccountLayout({ children }: { children: ReactNode }) {
  const t = useTranslations();
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <OfflineBanner />
      <AppHeader />
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4" data-testid="account">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-bold">{t("core.account.title")}</h1>
          <AdminLink showText testId="account-admin" />
        </div>
        <nav aria-label={t("core.account.sections")}>
          <ul ref={keepActiveInView} className="flex gap-1 overflow-x-auto">
            <li>
              <Link to="/account" activeOptions={{ exact: true }} className={tabClass}>
                {t("core.account.profile")}
              </Link>
            </li>
            <li>
              <Link to="/account/security" className={tabClass}>
                {t("core.account.security")}
              </Link>
            </li>
            <li>
              <Link to="/account/history" className={tabClass}>
                {t("core.account.history.tab")}
              </Link>
            </li>
            <li>
              <Link to="/account/notifications" className={tabClass}>
                {t("core.account.notifications")}
              </Link>
            </li>
            <li>
              <Link to="/account/devices" className={tabClass}>
                {t("core.account.devices")}
              </Link>
            </li>
            <li>
              <Link to="/account/api-keys" className={tabClass}>
                {t("core.account.apiKeys")}
              </Link>
            </li>
          </ul>
        </nav>
        {children}
      </main>
    </div>
  );
}
