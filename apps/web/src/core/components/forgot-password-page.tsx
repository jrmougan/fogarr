import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useRequestPasswordReset, useServerMeta } from "@fogarr/core/client";
import { errorStatus, failureText, retryAfterMinutes } from "@/core/api";
import { Button, Card, TextField } from "@/ui";
import { PasswordHelp } from "./password-help";

/**
 * «He olvidado la contraseña» (RF-NUC-13): pide un enlace por correo. Lo que se enseña al enviar es
 * siempre lo mismo, haya cuenta o no. Si la instancia no envía correo, explica cómo conseguirlo.
 */
export function ForgotPasswordPage() {
  const t = useTranslations();
  const meta = useServerMeta();
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6" data-testid="forgot-password">
      <p className="text-lg font-bold text-primary">{t("core.brand.name")}</p>
      <Card>
        <h1 className="text-xl font-bold">{t("core.account.resetHelpTitle")}</h1>
        {meta.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : meta.data?.features.mail === true ? <RequestForm /> : <PasswordHelp />}
        <Button asChild variant="ghost" className="self-start">
          <Link to="/login">{t("core.account.backToSignIn")}</Link>
        </Button>
      </Card>
    </main>
  );
}

function RequestForm() {
  const t = useTranslations();
  const request = useRequestPasswordReset();
  const [email, setEmail] = useState("");

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!request.isPending) request.mutate({ email: email.trim() });
  }

  function errorMessage(): string {
    const minutes = retryAfterMinutes(request.error);
    if (minutes !== null) return t("core.account.resetRequestWait", { minutes });
    return errorStatus(request.error) === 429 ? t("core.auth.tooManyAttempts") : failureText(request.error, t);
  }

  return (
    <>
      {/* Siempre montado: un lector de pantalla anuncia el cambio. */}
      <output className="text-sm" data-testid="forgot-password-done">
        {request.isSuccess ? t("core.account.resetRequestDone") : ""}
      </output>
      {request.isSuccess ? null : (
        <>
          <p className="text-sm text-muted">{t("core.account.resetRequestIntro")}</p>
          <form className="flex flex-col gap-4" onSubmit={submit} data-testid="forgot-password-form">
            <TextField
              label={t("core.auth.email")}
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
            {request.isError ? (
              <p role="alert" className="text-sm text-danger" data-testid="forgot-password-error">
                {errorMessage()}
              </p>
            ) : null}
            <Button type="submit" disabled={request.isPending}>
              {t(request.isPending ? "core.account.resetRequestSending" : "core.account.resetRequestSubmit")}
            </Button>
          </form>
        </>
      )}
    </>
  );
}
