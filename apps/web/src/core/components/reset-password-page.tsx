import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCompletePasswordReset, useServerMeta } from "@fogarr/core/client";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@fogarr/core/contract";
import { api, errorCode, errorStatus, failureText } from "@/core/api";
import { resetSession } from "@/core/auth";
import { Button, Card, TextField } from "@/ui";
import { PasswordHelp } from "./password-help";

/** Token del enlace `…/reset-password#token=…`, o `null` si el fragmento no lo lleva. */
function tokenOf(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return token && token.length <= 200 ? token : null;
}

function AskAgain() {
  const t = useTranslations();
  return (
    <Button asChild variant="secondary" className="self-start">
      <Link to="/forgot-password">{t("core.account.resetAskAgain")}</Link>
    </Button>
  );
}

/**
 * Restablecer la contraseña (RF-NUC-13). Con el enlace que genera quien administra el
 * servidor (`fogarr user reset-password <correo>`) se fija una contraseña nueva; sin enlace,
 * la página explica cómo conseguirlo o, si la instancia envía correo, lleva a pedirlo.
 */
export function ResetPasswordPage() {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const reset = useCompletePasswordReset();
  const meta = useServerMeta();
  const mail = meta.data?.features.mail === true;
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  // El token va en el FRAGMENTO, que el navegador no envía al servidor. Se guarda en memoria
  // y se quita de la barra de direcciones (sin dejar entrada en el historial), también si el
  // enlace se pega con esta página ya abierta.
  const incoming = tokenOf(hash);
  const [token, setToken] = useState(incoming);
  if (incoming && incoming !== token) setToken(incoming);
  useEffect(() => {
    if (incoming) void navigate({ to: "/reset-password", replace: true });
  }, [incoming, navigate]);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (reset.isPending || !token) return;
    setMismatch(password !== repeat);
    if (password !== repeat) return;
    try {
      await reset.mutateAsync({ token, password });
    } catch {
      return; // el error queda en `reset.error`
    }
    setPassword("");
    setRepeat("");
    // El servidor ha cerrado todas las sesiones de la cuenta, también la de este navegador si la había.
    resetSession({ queryClient, api });
    setDone(true);
  }

  const expired = !mismatch && errorCode(reset.error) === "RESET_LINK_INVALID";
  const failure = mismatch
    ? t("core.account.passwordMismatch")
    : !reset.isError
      ? null
      : errorStatus(reset.error) === 429
        ? t("core.auth.tooManyAttempts")
        : errorStatus(reset.error) === 400 || errorStatus(reset.error) === 422
          ? t("errors.VALIDATION_ERROR")
          : expired && mail
            ? t("core.account.resetLinkExpired")
            : failureText(reset.error, t);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6" data-testid="reset-password">
      <p className="text-lg font-bold text-primary">{t("core.brand.name")}</p>
      <Card>
        {done ? (
          <>
            <h1 className="text-xl font-bold">{t("core.account.resetTitle")}</h1>
            <output className="text-sm" data-testid="reset-done">
              {t("core.account.resetDone")}
            </output>
          </>
        ) : token ? (
          <>
            <h1 className="text-xl font-bold">{t("core.account.resetTitle")}</h1>
            <p className="text-sm text-muted">{t("core.account.resetIntro")}</p>
            <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="reset-form">
              <TextField
                label={t("core.account.newPassword")}
                hint={t("core.auth.passwordHint")}
                type="password"
                name="new-password"
                autoComplete="new-password"
                required
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <TextField
                label={t("core.account.repeatPassword")}
                type="password"
                name="repeat-password"
                autoComplete="new-password"
                required
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                value={repeat}
                onChange={(event) => setRepeat(event.target.value)}
              />
              {failure ? (
                <p role="alert" className="text-sm text-danger" data-testid="reset-error">
                  {failure}
                </p>
              ) : null}
              {expired && mail ? <AskAgain /> : null}
              <Button type="submit" disabled={reset.isPending}>
                {reset.isPending ? t("core.account.resetSaving") : t("core.account.resetSubmit")}
              </Button>
            </form>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold">{t("core.account.resetHelpTitle")}</h1>
            {meta.isPending ? (
              <p className="text-sm text-muted">{t("common.loading")}</p>
            ) : mail ? (
              <>
                <p className="text-sm text-muted">{t("core.account.resetByMail")}</p>
                <AskAgain />
              </>
            ) : (
              <PasswordHelp />
            )}
          </>
        )}
        <Button asChild variant="ghost" className="self-start">
          <Link to="/login">{t("core.account.backToSignIn")}</Link>
        </Button>
      </Card>
    </main>
  );
}
