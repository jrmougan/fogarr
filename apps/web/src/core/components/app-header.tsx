import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { api } from "@/core/api";
import { resetSession, signOut } from "@/core/auth";
import { Button, Icon } from "@/ui";

/** Cabecera de la zona autenticada: marca, lo que aporte cada pantalla y «Cerrar sesión». */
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
    await navigate({ to: "/login", replace: true });
  }

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
      <Link to="/" className="text-lg font-bold text-primary">
        {t("core.brand.name")}
      </Link>
      <div className="flex items-center gap-1">
        {children}
        <Button variant="ghost" onClick={() => void leave()} disabled={leaving}>
          <Icon name="LogOut" />
          {t("core.auth.signOut")}
        </Button>
      </div>
    </header>
  );
}
