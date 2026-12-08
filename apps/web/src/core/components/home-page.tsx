import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { PREVIEW_HOUSEHOLD_ID } from "@/core/household";
import { Button } from "@/ui";
import { ServerStatusCard } from "./server-status-card";

/** Portada provisional de la web: estado del servidor y acceso al hogar de muestra. */
export function HomePage() {
  const t = useTranslations();
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">{t("core.web.homeTitle")}</h1>
        <p className="text-muted">{t("core.brand.tagline")}</p>
      </header>
      <p className="text-sm">{t("core.web.homeIntro")}</p>
      <ServerStatusCard />
      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <Link to="/h/$householdId" params={{ householdId: PREVIEW_HOUSEHOLD_ID }}>
            {t("core.web.openPreview")}
          </Link>
        </Button>
        <Button asChild variant="secondary">
          {/* Enlace normal: es un documento del servidor, no una ruta de la web. */}
          <a href="/api/v1/openapi.json">{t("core.web.apiDocs")}</a>
        </Button>
      </div>
    </main>
  );
}
