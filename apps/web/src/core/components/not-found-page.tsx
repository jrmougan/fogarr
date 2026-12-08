import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { Button } from "@/ui";

/** Ruta que no existe, hogar sin acceso o módulo inactivo: la web no distingue los casos. */
export function NotFoundPage() {
  const t = useTranslations();
  return (
    <main className="mx-auto flex max-w-xl flex-col items-start gap-4 p-6" data-testid="not-found">
      <h1 className="text-2xl font-bold">404</h1>
      <p className="text-muted">{t("errors.NOT_FOUND")}</p>
      <Button asChild variant="secondary">
        <Link to="/">{t("common.back")}</Link>
      </Button>
    </main>
  );
}
