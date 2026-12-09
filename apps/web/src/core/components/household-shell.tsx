import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { moduleNavigation, visibleNavigation, type HouseholdView, type WebRegistry } from "@/core/household";
import { api } from "@/core/api";
import { resetSession, signOut } from "@/core/auth";
import { Button, Icon } from "@/ui";
import { OfflineBanner } from "./offline-banner";

const linkClass =
  "flex min-h-11 items-center gap-2 rounded-card px-3 text-sm text-muted hover:bg-surface hover:text-text data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-primary";

/**
 * Carcasa de un hogar: cabecera, navegación GENERADA desde el registro de módulos (un
 * módulo nuevo aparece aquí sin tocar este fichero) y el contenido de la ruta.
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
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [leaving, setLeaving] = useState(false);

  async function leave(): Promise<void> {
    setLeaving(true);
    // La sesión se cierra en el servidor; si no se ha podido, seguimos dentro.
    if (!(await signOut())) {
      setLeaving(false);
      return;
    }
    resetSession({ queryClient, api });
    await navigate({ to: "/login", replace: true });
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <OfflineBanner />
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <Link to="/" className="text-lg font-bold text-primary">
          {t("core.brand.name")}
        </Link>
        <div className="flex items-center gap-3">
          <span className="text-sm text-muted" data-testid="household-name">
            {household.name ?? t("core.household.preview")}
          </span>
          <Button variant="ghost" onClick={() => void leave()} disabled={leaving}>
            <Icon name="LogOut" />
            {t("core.auth.signOut")}
          </Button>
        </div>
      </header>
      {household.preview ? (
        <p className="border-b border-border bg-surface px-4 py-2 text-sm text-muted">
          {t("core.household.previewNotice")}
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
          </ul>
        </nav>
        <main className="flex-1 p-4">{children}</main>
      </div>
    </div>
  );
}
