import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useAccountSecurity, useConfirmEmail } from "@fogarr/core/client";
import { api, errorCode, errorStatus, failureText, retryAfterMinutes } from "@/core/api";
import { resetSession } from "@/core/auth";
import { Button, Card } from "@/ui";
import { QueryNote } from "./admin-parts";
import { useLinkToken } from "./use-link-token";

/**
 * Qué se está confirmando, con las direcciones a la vista, y el botón. El enlace puede habérselo pasado otra
 * persona: sin decir a dónde va la cuenta, quien lo abre no podría darse cuenta. Hasta saberlo no hay botón.
 */
function ConfirmStep({ isPending, onConfirm }: { isPending: boolean; onConfirm(): void }) {
  const t = useTranslations();
  const security = useAccountSecurity();
  const email = security.data?.email;
  if (!email) return <QueryNote query={security} />;
  return (
    <>
      {email.pendingAddress ? (
        <div className="flex flex-col gap-3 text-sm" data-testid="confirm-email-change">
          <p>{t("core.account.confirmEmail.introChange")}</p>
          <dl className="flex flex-col gap-2 wrap-anywhere">
            <div>
              <dt className="text-muted">{t("core.account.confirmEmail.from")}</dt>
              <dd className="font-medium">{email.address ?? t("core.account.confirmEmail.none")}</dd>
            </div>
            <div>
              <dt className="text-muted">{t("core.account.confirmEmail.to")}</dt>
              <dd className="font-medium">{email.pendingAddress}</dd>
            </div>
          </dl>
          <p>{t("core.account.confirmEmail.warning")}</p>
        </div>
      ) : (
        <p className="text-sm wrap-anywhere text-muted">{t("core.account.confirmEmail.intro", { email: email.address ?? "" })}</p>
      )}
      <Button className="self-start" disabled={isPending} onClick={onConfirm} data-testid="confirm-email-submit">
        {t(isPending ? "core.account.confirmEmail.submitting" : "core.account.confirmEmail.submit")}
      </Button>
    </>
  );
}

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
            {error ? (
              <p role="alert" className="text-sm text-danger" data-testid="confirm-email-error">
                {wait !== null ? t("core.account.emailSection.wait", { minutes: wait }) : failureText(error, t)}
              </p>
            ) : null}
            <ConfirmStep isPending={isPending} onConfirm={confirm} />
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
