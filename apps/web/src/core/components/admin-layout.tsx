import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { api, errorStatus } from "@/core/api";
import { keepActiveInView } from "@/ui";
import { AppHeader } from "./app-header";
import { OfflineBanner } from "./offline-banner";

const tabClass =
  "flex min-h-11 items-center rounded-card px-3 text-sm whitespace-nowrap text-muted hover:bg-surface hover:text-text data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-primary";

const TABS = [
  { to: "/admin/status", label: "core.admin.tabs.status" },
  { to: "/admin/users", label: "core.admin.tabs.users" },
  { to: "/admin/households", label: "core.admin.tabs.households" },
  { to: "/admin/backups", label: "core.admin.tabs.backups" },
  { to: "/admin/settings", label: "core.admin.tabs.settings" },
] as const;

/** ¿Es la clave de una petición de `/admin`? Las de oRPC empiezan por la ruta: `["core", "adminUsers", "list"]`. */
export function isAdminKey(key: unknown): boolean {
  const path = Array.isArray(key) ? (key[0] as unknown) : null;
  return Array.isArray(path) && path[0] === "core" && typeof path[1] === "string" && /^admin[A-Z]/.test(path[1]);
}

/**
 * Un 404 de `/admin` puede ser la guarda: se ha dejado de administrar con la página abierta. Se
 * relee la sesión y la guarda de la ruta decide; si es otra cosa (una cuenta que no existe), no
 * cambia nada y la pantalla enseña su error.
 */
function useAdminGuardWatch(): void {
  const queryClient = useQueryClient();
  const router = useRouter();
  useEffect(() => {
    const recheck = async () => {
      await queryClient.invalidateQueries({ queryKey: api.core.me.key(), refetchType: "none" });
      await router.invalidate();
    };
    const stopQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "error" && isAdminKey(event.query.queryKey) && errorStatus(event.action.error) === 404) void recheck();
    });
    const stopMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "error" && isAdminKey(event.mutation.options.mutationKey) && errorStatus(event.action.error) === 404) void recheck();
    });
    return () => {
      stopQueries();
      stopMutations();
    };
  }, [queryClient, router]);
}

/** Administración de la instancia (RF-NUC-67, `/admin`). La guarda de la ruta ya ha comprobado que se administra. */
export function AdminLayout({ children }: { children: ReactNode }) {
  const t = useTranslations();
  useAdminGuardWatch();
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <OfflineBanner />
      <AppHeader />
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4" data-testid="admin">
        <h1 className="text-xl font-bold">{t("core.admin.title")}</h1>
        <nav aria-label={t("core.admin.sections")}>
          <ul ref={keepActiveInView} className="flex gap-1 overflow-x-auto">
            {TABS.map((tab) => (
              <li key={tab.to}>
                <Link to={tab.to} className={tabClass}>
                  {t(tab.label)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {children}
      </main>
    </div>
  );
}
