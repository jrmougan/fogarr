import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useConfirmEmail } from "@fogarr/core/client";
import { api, errorCode, errorStatus, failureText, retryAfterMinutes } from "@/core/api";
import { resetSession } from "@/core/auth";
import { Button, Card } from "@/ui";
import { useLinkToken } from "./use-link-token";

/**
 * Confirmar el correo (RF-NUC-176 y RF-NUC-177) con el enlace que llega en un mensaje. Hace falta pulsar
 * el botón: hay programas de correo que abren los enlaces por su cuenta. Sin sesión se pide entrar y
 * volver a abrirlo; el token no se pasa a `/login`, porque en la dirección acabaría en el registro de un proxy.
 */
export function ConfirmEmailPage({ signedIn }: { signedIn: boolean }) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const { mutate, reset, isPending, data, error } = useConfirmEmail();
  const { token, incoming } = useLinkToken("/confirm-email");
  // Un enlace abierto con la página ya abierta empieza de cero.
  useEffect(() => {
    if (incoming) reset();
  }, [incoming, reset]);

  const status = errorStatus(error);
  // Un token recortado no pasa la validación: para quien lo abre, es otro enlace que no vale.
  const invalid = errorCode(error) === "EMAIL_LINK_INVALID" || status === 400 || status === 422;
  const wait = retryAfterMinutes(error);
  const step = !token ? "missing" : data ? "done" : !signedIn || status === 401 ? "signIn" : invalid ? "invalid" : "ready";

  function confirm(): void {
    if (!token || isPending) return;
    mutate(
      { token },
      {
        onError: (failure) => {
          // La sesión ha caducado: si se quedara en la caché, `/login` devolvería dentro.
          if (errorStatus(failure) === 401) resetSession({ queryClient, api });
        },
      },
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6" data-testid="confirm-email">
      <p className="text-lg font-bold text-primary">{t("core.brand.name")}</p>
      <Card>
        <h1 className="text-xl font-bold">{t("core.account.confirmEmail.title")}</h1>
        {/* Siempre montado: un lector de pantalla anuncia el cambio. */}
        <output className="text-sm wrap-anywhere" data-testid="confirm-email-done">
          {data ? t(data.changed ? "core.account.confirmEmail.changed" : "core.account.confirmEmail.verified", { email: data.email }) : ""}
        </output>
        {step === "missing" ? <p className="text-sm text-muted">{t("core.account.confirmEmail.missing")}</p> : null}
        {step === "signIn" ? (
          <div className="flex flex-col gap-3" data-testid="confirm-email-sign-in">
            <p role={status === 401 ? "alert" : undefined} className="text-sm">
              {t("core.account.confirmEmail.signIn")}
            </p>
            <Button asChild className="self-start">
              <Link to="/login">{t("core.account.confirmEmail.signInAction")}</Link>
            </Button>
          </div>
        ) : null}
        {step === "invalid" ? (
          <p role="alert" className="text-sm text-danger" data-testid="confirm-email-invalid">
            {t("core.account.confirmEmail.invalid")}
          </p>
        ) : null}
        {step === "ready" ? (
          <>
            <p className="text-sm text-muted">{t("core.account.confirmEmail.intro")}</p>
            {error ? (
              <p role="alert" className="text-sm text-danger" data-testid="confirm-email-error">
                {wait !== null ? t("core.account.emailSection.wait", { minutes: wait }) : failureText(error, t)}
              </p>
            ) : null}
            <Button className="self-start" disabled={isPending} onClick={confirm} data-testid="confirm-email-submit">
              {t(isPending ? "core.account.confirmEmail.submitting" : "core.account.confirmEmail.submit")}
            </Button>
          </>
        ) : null}
        {signedIn && (step === "done" || step === "invalid") ? (
          <Button asChild variant="secondary" className="self-start">
            <Link to="/account/security">{t("core.account.confirmEmail.toSecurity")}</Link>
          </Button>
        ) : null}
      </Card>
    </main>
  );
}
