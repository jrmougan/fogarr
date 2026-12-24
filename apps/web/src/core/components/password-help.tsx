import { useTranslations } from "use-intl";

/** Cómo conseguir un enlace para fijar la contraseña en una instancia que no envía correo (RF-NUC-13). */
export function PasswordHelp() {
  const t = useTranslations();
  return (
    <>
      <p className="text-sm text-muted" data-testid="reset-help">
        {t("core.account.resetHelp")}
      </p>
      <code className="rounded-card border border-border bg-background p-3 text-sm break-all">docker compose exec app fogarr user reset-password correo@ejemplo.org</code>
      <p className="text-sm text-muted">{t("core.account.resetHelpAfter")}</p>
    </>
  );
}
