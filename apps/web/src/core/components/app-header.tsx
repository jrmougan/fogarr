import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { api } from "@/core/api";
import { resetSession, signOut } from "@/core/auth";
import { Button, Icon } from "@/ui";
import { cn } from "@/ui/cn";
import { AdminLink } from "./admin-link";

/**
 * Cabecera de la zona autenticada: marca, lo que aporte cada pantalla, «Administración», «Mi cuenta» y «Cerrar sesión».
 * Por debajo de 640 px, si la pantalla aporta algo (el hogar abierto), la marca se quita: no cabe en la misma fila.
 */
export function AppHeader({ children }: { children?: ReactNode }) {
  const t = useTranslations();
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
    await navigate({ to: "/login", replace: true, ignoreBlocker: true });
  }

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
      <Link to="/" className={cn("min-h-11 items-center text-lg font-bold text-primary", children ? "hidden sm:flex" : "flex")}>
        {t("core.brand.name")}
      </Link>
      <div className={cn("flex min-w-0 items-center gap-1", children && "w-full justify-between sm:w-auto")}>
        {children}
        {/* En móvil no cabe junto al nombre del hogar: se llega desde «Mi cuenta». */}
        <AdminLink className="hidden sm:flex" testId="nav-admin" />
        <Link
          to="/account"
          aria-label={t("core.account.open")}
          title={t("core.account.open")}
          className="flex min-h-11 shrink-0 items-center gap-2 rounded-card px-3 text-sm text-muted hover:bg-surface hover:text-text"
          data-testid="nav-account"
        >
          <Icon name="CircleUser" />
        </Link>
        {/* Por debajo de 640 px, solo el icono: el texto le quitaría el sitio al nombre del hogar. */}
        <Button variant="ghost" className="shrink-0 px-3 sm:px-4" title={t("core.auth.signOut")} onClick={() => void leave()} disabled={leaving}>
          <Icon name="LogOut" />
          <span className="sr-only sm:not-sr-only">{t("core.auth.signOut")}</span>
        </Button>
      </div>
    </header>
  );
}
