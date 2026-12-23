import { Link, useRouteContext } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { Session } from "@/core/auth";
import { cn, Icon } from "@/ui";

/** Enlace a `/admin`, solo para quien administra la instalación. Es comodidad: quien decide es la API. */
export function AdminLink({ showText = false, className, testId }: { showText?: boolean; className?: string; testId: string }) {
  const t = useTranslations();
  const isAdmin = useRouteContext({ strict: false, select: (context: { session?: Session }) => context.session?.isInstanceAdmin === true });
  if (!isAdmin) return null;
  return (
    <Link
      to="/admin/status"
      aria-label={t("core.admin.open")}
      title={t("core.admin.open")}
      className={cn("min-h-11 shrink-0 items-center gap-2 rounded-card px-3 text-sm text-muted hover:bg-surface hover:text-text", className ?? "flex")}
      data-testid={testId}
    >
      <Icon name="ServerCog" />
      {showText ? t("core.admin.open") : null}
    </Link>
  );
}
