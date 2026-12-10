import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { PASSWORD_MAX_LENGTH } from "@fogarr/core/contract";
import { useServerMeta } from "@fogarr/core/client";
import { api } from "@/core/api";
import { confirmSession, signIn, type SignInResult } from "@/core/auth";
import { Button, Card, TextField } from "@/ui";
import { LocaleSelect } from "./locale-select";
import { ThemeSelect } from "./theme-select";

type Failure = Exclude<SignInResult, { ok: true }>["reason"] | "sessionNotKept";

const FAILURE_KEYS = {
  invalid: "core.auth.invalidCredentials",
  rateLimited: "core.auth.tooManyAttempts",
  unavailable: "core.server.unreachable",
  sessionNotKept: "core.auth.sessionNotKept",
} as const satisfies Record<Failure, string>;

/**
 * Inicio de sesión con correo y contraseña (RF-NUC-11). El error es siempre el mismo
 * mensaje genérico: la pantalla no dice si el correo existe.
 */
export function LoginPage({ redirectTo }: { redirectTo: string | null }) {
  const t = useTranslations();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const meta = useServerMeta();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setFailure(null);
    const result = await signIn(email.trim(), password);
    if (!result.ok) {
      setPending(false);
      setFailure(result.reason);
      setPassword("");
      return;
    }
    // Sin comprobarlo, una cookie descartada por el navegador devolvía a esta pantalla con
    // el botón en «Entrando…» para siempre.
    const session = await confirmSession({ queryClient, api });
    if (session !== "ok") {
      setPending(false);
      setFailure(session);
      return;
    }
    // `redirectTo` ya está validado como ruta interna (`safeRedirect`).
    await navigate({ href: redirectTo ?? "/", replace: true });
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <header className="flex flex-col gap-1">
        <p className="text-lg font-bold text-primary">{t("core.brand.name")}</p>
        {meta.data ? (
          <p className="text-sm text-muted" data-testid="instance-name">
            {meta.data.instanceName}
          </p>
        ) : null}
      </header>
      <Card>
        <h1 className="text-xl font-bold">{t("core.auth.signInTitle")}</h1>
        <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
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
          <TextField
            label={t("core.auth.password")}
            type="password"
            name="password"
            autoComplete="current-password"
            required
            maxLength={PASSWORD_MAX_LENGTH}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          {failure ? (
            <p role="alert" className="text-sm text-danger" data-testid="sign-in-error">
              {t(FAILURE_KEYS[failure])}
            </p>
          ) : null}
          <Button type="submit" disabled={pending}>
            {pending ? t("core.auth.signingIn") : t("core.auth.signIn")}
          </Button>
        </form>
        <Button asChild variant="ghost" className="self-start">
          <Link to="/reset-password">{t("core.auth.forgotPassword")}</Link>
        </Button>
        {meta.data?.features.registration === "open" ? (
          <Button asChild variant="ghost" className="self-start">
            <Link to="/register">{t("core.auth.createAccount")}</Link>
          </Button>
        ) : null}
      </Card>
      <LocaleSelect />
      <ThemeSelect />
    </main>
  );
}
