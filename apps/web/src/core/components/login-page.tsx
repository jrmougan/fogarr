import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { PASSWORD_MAX_LENGTH, type SsoError } from "@fogarr/core/contract";
import { useServerMeta } from "@fogarr/core/client";
import { api } from "@/core/api";
import { confirmSession, signIn, startSso, verifySecondFactor, type SecondFactorResult, type SignInResult, type SsoStartResult } from "@/core/auth";
import { Button, Card, TextField } from "@/ui";
import { LocaleSelect } from "./locale-select";
import { ThemeSelect } from "./theme-select";

type ReasonOf<Result extends { ok: boolean }> = Extract<Result, { ok: false }> extends { reason: infer Reason } ? Reason : never;
/** Lo que se explica en el primer paso; `expired` es un segundo paso que hay que volver a empezar. */
type Failure = Exclude<ReasonOf<SignInResult>, "twoFactor"> | ReasonOf<SsoStartResult> | "sessionNotKept" | "expired";
type CodeFailure = Exclude<ReasonOf<SecondFactorResult>, "expired">;

const FAILURE_KEYS = {
  invalid: "core.auth.invalidCredentials",
  rateLimited: "core.auth.tooManyAttempts",
  unavailable: "core.server.unreachable",
  serverFailed: "core.server.failed",
  ssoUnavailable: "errors.SSO_UNAVAILABLE",
  sessionNotKept: "core.auth.sessionNotKept",
  expired: "core.auth.secondFactorExpired",
} as const satisfies Record<Failure, string>;

const CODE_FAILURE_KEYS = {
  invalidCode: "core.auth.invalidCode",
  retry: "core.auth.secondFactorRetry",
  rateLimited: "core.auth.tooManyAttempts",
  unavailable: "core.server.unreachable",
  serverFailed: "core.server.failed",
} as const satisfies Record<CodeFailure, string>;

export interface LoginPageProps {
  /** Ya validado como ruta interna (`safeRedirect`). */
  redirectTo: string | null;
  /** Vuelta del SSO con el segundo factor activo: solo falta el código. */
  secondStep?: boolean;
  ssoError?: SsoError | null;
  /** Se acaba de borrar la cuenta (RF-NUC-17). */
  accountDeleted?: boolean;
}

/**
 * Inicio de sesión: correo y contraseña (RF-NUC-11) o SSO (RF-NUC-16) y, si la cuenta lo
 * tiene activo, el código del segundo factor (RF-NUC-15) en esta misma página. El error de
 * las credenciales es siempre el mismo mensaje genérico: no dice si el correo existe.
 */
export function LoginPage({ redirectTo, secondStep = false, ssoError = null, accountDeleted = false }: LoginPageProps) {
  const t = useTranslations();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const meta = useServerMeta();
  const [step, setStep] = useState<"credentials" | "code">(secondStep ? "code" : "credentials");
  const [failure, setFailure] = useState<Failure | null>(null);
  /** Texto del servidor que sustituye al del motivo (dirección equivocada). */
  const [failureText, setFailureText] = useState<string | null>(null);
  const [providerError, setProviderError] = useState(ssoError);

  /** Con la cookie ya puesta por el servidor: comprueba que se ha guardado y entra. */
  async function enter(): Promise<void> {
    // Sin comprobarlo, una cookie descartada por el navegador devolvía a esta pantalla con
    // el botón en «Entrando…» para siempre.
    const session = await confirmSession({ queryClient, api });
    if (session !== "ok") return restart(session);
    await navigate({ href: redirectTo ?? "/", replace: true });
  }

  function fail(reason: Failure | null, text: string | null = null): void {
    setFailure(reason);
    setFailureText(text);
    setProviderError(null);
  }

  function restart(reason: Failure | null): void {
    fail(reason);
    setStep("credentials");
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
      {accountDeleted ? (
        <output className="rounded-card border border-border bg-surface p-3 text-sm" data-testid="account-deleted">
          {t("core.account.removal.done")}
        </output>
      ) : null}
      {step === "code" ? (
        <SecondFactorStep onVerified={enter} onRestart={restart} />
      ) : (
        <CredentialsStep
          message={failure ? (failureText ?? t(FAILURE_KEYS[failure])) : providerError ? t(`core.sso.errors.${providerError}`) : null}
          sso={meta.data?.features.oidc === true}
          mail={meta.data?.features.mail === true}
          openRegistration={meta.data?.features.registration === "open"}
          redirectTo={redirectTo}
          onFailure={fail}
          onSecondFactor={() => setStep("code")}
          onSignedIn={enter}
        />
      )}
      <LocaleSelect />
      <ThemeSelect />
    </main>
  );
}

interface CredentialsStepProps {
  message: string | null;
  sso: boolean;
  mail: boolean;
  openRegistration: boolean;
  redirectTo: string | null;
  onFailure(reason: Failure | null, text?: string): void;
  onSecondFactor(): void;
  onSignedIn(): Promise<void>;
}

function CredentialsStep({ message, sso, mail, openRegistration, redirectTo, onFailure, onSecondFactor, onSignedIn }: CredentialsStepProps) {
  const t = useTranslations();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState<"password" | "sso" | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setPending("password");
    onFailure(null);
    const result = await signIn(email.trim(), password);
    if (result.ok) {
      await onSignedIn();
    } else {
      setPassword("");
      if (result.reason === "twoFactor") onSecondFactor();
      else onFailure(result.reason, result.message);
    }
    setPending(null);
  }

  async function enterWithSso(): Promise<void> {
    if (pending) return;
    setPending("sso");
    onFailure(null);
    const result = await startSso(redirectTo ?? "/");
    if (!result.ok) onFailure(result.reason, result.message);
    // También al irse: si se vuelve con «Atrás», el navegador puede enseñar esta misma página.
    setPending(null);
  }

  return (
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
        {message ? (
          <p role="alert" className="text-sm text-danger" data-testid="sign-in-error">
            {message}
          </p>
        ) : null}
        <Button type="submit" disabled={pending !== null}>
          {pending === "password" ? t("core.auth.signingIn") : t("core.auth.signIn")}
        </Button>
      </form>
      {sso ? (
        <Button variant="secondary" disabled={pending !== null} onClick={() => void enterWithSso()} data-testid="sign-in-sso">
          {pending === "sso" ? t("core.sso.leaving") : t("core.sso.signIn")}
        </Button>
      ) : null}
      <Button asChild variant="ghost" className="self-start">
        <Link to={mail ? "/forgot-password" : "/reset-password"}>{t("core.auth.forgotPassword")}</Link>
      </Button>
      {openRegistration ? (
        <Button asChild variant="ghost" className="self-start">
          <Link to="/register">{t("core.auth.createAccount")}</Link>
        </Button>
      ) : null}
    </Card>
  );
}

/** Segundo paso (RF-NUC-15): el código de la aplicación de autenticación o uno de recuperación. */
function SecondFactorStep({ onVerified, onRestart }: { onVerified(): Promise<void>; onRestart(reason: Failure | null): void }) {
  const t = useTranslations();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<CodeFailure | null>(null);
  const [failureText, setFailureText] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // Al llegar, al cambiar de clase de código y tras un fallo, el cursor queda en el campo.
  useEffect(() => {
    if (!pending) input.current?.focus();
  }, [recovery, pending]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setFailure(null);
    const result = await verifySecondFactor(code, recovery ? "recovery" : "totp");
    if (result.ok) return onVerified();
    if (result.reason === "expired") return onRestart("expired");
    // Con `retry` y sin conexión el código sigue valiendo: no se borra.
    if (result.reason === "invalidCode") setCode("");
    setFailure(result.reason);
    setFailureText(result.message ?? null);
    setPending(false);
  }

  function switchKind(): void {
    setRecovery(!recovery);
    setCode("");
    setFailure(null);
  }

  return (
    <Card>
      <h1 className="text-xl font-bold">{t("core.auth.secondFactorTitle")}</h1>
      <p className="text-sm text-muted">{t(recovery ? "core.auth.secondFactorRecoveryIntro" : "core.auth.secondFactorIntro")}</p>
      <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="second-factor">
        <TextField
          key={recovery ? "recovery" : "totp"}
          ref={input}
          label={t(recovery ? "core.auth.recoveryCode" : "core.auth.secondFactorCode")}
          name="code"
          inputMode={recovery ? "text" : "numeric"}
          autoComplete={recovery ? "off" : "one-time-code"}
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={recovery ? 40 : 10}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        {failure ? (
          <p role="alert" className="text-sm text-danger" data-testid="second-factor-error">
            {failureText ?? t(failure === "invalidCode" && recovery ? "core.auth.invalidRecoveryCode" : CODE_FAILURE_KEYS[failure])}
          </p>
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? t("core.auth.verifying") : t("core.auth.verify")}
        </Button>
      </form>
      <Button variant="ghost" className="self-start" disabled={pending} onClick={switchKind}>
        {t(recovery ? "core.auth.useAuthenticator" : "core.auth.useRecoveryCode")}
      </Button>
      <Button variant="ghost" className="self-start" disabled={pending} onClick={() => onRestart(null)}>
        {t("core.auth.startOver")}
      </Button>
    </Card>
  );
}
