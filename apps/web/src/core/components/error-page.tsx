import { useRouter } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { failureText } from "@/core/api";
import { Button } from "@/ui";

/** Una ruta no ha podido cargar (sin red, o el servidor ha fallado): aviso y reintento, sin detalles técnicos. */
export function ErrorPage({ error }: { error: unknown }) {
  const t = useTranslations();
  const router = useRouter();
  return (
    <main className="mx-auto flex max-w-xl flex-col items-start gap-4 p-6" data-testid="load-error">
      <h1 className="text-2xl font-bold">{t("core.web.loadError")}</h1>
      <p role="alert" className="text-muted">
        {failureText(error, t)}
      </p>
      <Button variant="secondary" onClick={() => void router.invalidate()}>
        {t("common.retry")}
      </Button>
    </main>
  );
}
