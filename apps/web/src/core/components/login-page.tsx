import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { PREVIEW_HOUSEHOLD_ID } from "@/core/household";
import { Button, Card } from "@/ui";

/**
 * Pantalla de acceso PROVISIONAL.
 * TODO(core/auth): formulario real (correo y contraseña, OIDC, passkeys) con Better Auth.
 */
export function LoginPage() {
  const t = useTranslations();
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-6">
      <h1 className="text-2xl font-bold">{t("core.brand.name")}</h1>
      <Card>
        <p className="text-sm text-muted">{t("core.household.previewNotice")}</p>
        <Button asChild>
          <Link to="/h/$householdId" params={{ householdId: PREVIEW_HOUSEHOLD_ID }}>
            {t("core.web.openPreview")}
          </Link>
        </Button>
      </Card>
    </main>
  );
}
