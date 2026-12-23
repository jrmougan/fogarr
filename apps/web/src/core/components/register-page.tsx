import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useServerMeta } from "@fogarr/core/client";
import { failureText } from "@/core/api";
import { Button, Card } from "@/ui";
import { RegisterForm } from "./register-form";

/**
 * Registro abierto (RF-NUC-10, `FOGARR_REGISTRATION=open`). Con otra política la página lo
 * explica y no ofrece el formulario; quien decide es el servidor.
 */
export function RegisterPage() {
  const t = useTranslations();
  const navigate = useNavigate();
  const meta = useServerMeta();
  const policy = meta.data?.features.registration;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6" data-testid="register">
      <p className="text-lg font-bold text-primary">{t("core.brand.name")}</p>
      <Card>
        <h1 className="text-xl font-bold">{t("core.auth.registerTitle")}</h1>
        {meta.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {meta.isError ? <p className="text-sm text-danger">{failureText(meta.error, t)}</p> : null}
        {policy === "open" ? (
          <>
            <p className="text-sm text-muted">{t("core.auth.registerIntro")}</p>
            <RegisterForm onSignedIn={() => navigate({ to: "/", replace: true })} />
          </>
        ) : meta.data ? (
          <p className="text-sm text-muted" data-testid="register-unavailable">
            {t(policy === "closed" ? "core.auth.registrationClosed" : "core.auth.registrationInviteOnly")}
          </p>
        ) : null}
        <Button asChild variant="ghost" className="self-start">
          <Link to="/login">{t("core.auth.haveAccount")}</Link>
        </Button>
      </Card>
    </main>
  );
}
