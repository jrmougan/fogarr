import { useRouter } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { Button } from "@/ui";

/** Una ruta no ha podido cargar (sin red, servidor caído): aviso y reintento, sin detalles técnicos. */
export function ErrorPage() {
  const t = useTranslations();
  const router = useRouter();
  return (
    <main className="mx-auto flex max-w-xl flex-col items-start gap-4 p-6" data-testid="load-error">
      <h1 className="text-2xl font-bold">{t("core.web.loadError")}</h1>
      <p role="alert" className="text-muted">
        {t("core.server.unreachable")}
      </p>
      <Button variant="secondary" onClick={() => void router.invalidate()}>
        {t("common.retry")}
      </Button>
    </main>
  );
}
