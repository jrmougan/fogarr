import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCompletePasswordReset } from "@fogarr/core/client";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@fogarr/core/contract";
import { api, errorCode, errorStatus, errorText, wrongAddressText } from "@/core/api";
import { resetSession } from "@/core/auth";
import { Button, Card, TextField } from "@/ui";

/** Token del enlace `…/reset-password#token=…`, o `null` si el fragmento no lo lleva. */
function tokenOf(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return token && token.length <= 200 ? token : null;
}

/**
 * Restablecer la contraseña (RF-NUC-13). Con el enlace que genera quien administra el
 * servidor (`fogarr user reset-password <correo>`) se fija una contraseña nueva; sin enlace,
 * la página explica cómo conseguirlo. No pregunta ningún correo: no hay nada que enumerar.
 * TODO(core/mail): «he olvidado la contraseña» por correo cuando haya SMTP.
 */
export function ResetPasswordPage() {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const reset = useCompletePasswordReset();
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

  const failure = mismatch
    ? t("core.account.passwordMismatch")
    : !reset.isError
      ? null
      : errorStatus(reset.error) === 429
        ? t("core.auth.tooManyAttempts")
        : errorStatus(reset.error) === 400 || errorStatus(reset.error) === 422
          ? t("errors.VALIDATION_ERROR")
          : errorCode(reset.error) === "RESET_LINK_INVALID"
            ? errorText(reset.error)
            : (wrongAddressText(reset.error) ?? t("core.server.unreachable"));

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
              <Button type="submit" disabled={reset.isPending}>
                {reset.isPending ? t("core.account.resetSaving") : t("core.account.resetSubmit")}
              </Button>
            </form>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold">{t("core.account.resetHelpTitle")}</h1>
            <p className="text-sm text-muted" data-testid="reset-help">
              {t("core.account.resetHelp")}
            </p>
            <code className="rounded-card border border-border bg-background p-3 text-sm break-all">docker compose exec app fogarr user reset-password correo@ejemplo.org</code>
            <p className="text-sm text-muted">{t("core.account.resetHelpAfter")}</p>
          </>
        )}
        <Button asChild variant="ghost" className="self-start">
          <Link to="/login">{t("core.account.backToSignIn")}</Link>
        </Button>
      </Card>
    </main>
  );
}
