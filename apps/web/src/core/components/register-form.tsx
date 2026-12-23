import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useRegister } from "@fogarr/core/client";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@fogarr/core/contract";
import { api, errorCode, errorStatus, errorText, failureText } from "@/core/api";
import { confirmSession, signIn } from "@/core/auth";
import { getLocale } from "@/core/i18n";
import { Button, TextField } from "@/ui";

const FOLLOW_UP_KEYS = {
  signIn: "core.auth.registerFollowUp",
  rateLimited: "core.auth.tooManyAttempts",
  unavailable: "core.server.unreachable",
  serverFailed: "core.server.failed",
  sessionNotKept: "core.auth.sessionNotKept",
} as const;

/**
 * Alta de una cuenta (RF-NUC-10). El servidor responde lo mismo exista o no el correo y no
 * abre sesión: aquí se inicia después con los mismos datos. Si no entra, el mensaje es
 * genérico. Con `inviteToken`, la cuenta nueva nace ya unida al hogar que invita.
 * `onSignedIn` se llama con la sesión ya abierta.
 */
export function RegisterForm({ inviteToken, onSignedIn }: { inviteToken?: string; onSignedIn(): void | Promise<void> }) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const register = useRegister();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [followUp, setFollowUp] = useState<"signIn" | "rateLimited" | "unavailable" | "serverFailed" | "sessionNotKept" | null>(null);
  const pending = register.isPending || signingIn;

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setFollowUp(null);
    try {
      await register.mutateAsync({ name: name.trim(), email: email.trim(), password, locale: getLocale(), ...(inviteToken ? { inviteToken } : {}) });
    } catch {
      return; // el error queda en `register.error`
    }
    setSigningIn(true);
    const result = await signIn(email.trim(), password);
    if (!result.ok) {
      setSigningIn(false);
      setPassword("");
      // `twoFactor`: el correo ya tenía cuenta y pide un código; se entra por `/login`.
      setFollowUp(result.reason === "invalid" || result.reason === "twoFactor" ? "signIn" : result.reason);
      return;
    }
    const session = await confirmSession({ queryClient, api });
    if (session !== "ok") {
      setSigningIn(false);
      setFollowUp(session);
      return;
    }
    await onSignedIn();
  }

  const failure = followUp
    ? t(FOLLOW_UP_KEYS[followUp])
    : !register.isError
      ? null
      : errorStatus(register.error) === 429
        ? t("core.auth.tooManyAttempts")
        : errorStatus(register.error) === 400 || errorStatus(register.error) === 422
          ? t("errors.VALIDATION_ERROR")
          : ["REGISTRATION_CLOSED", "INVITE_REQUIRED", "HOUSEHOLD_FULL"].includes(errorCode(register.error) ?? "")
            ? errorText(register.error)
            : failureText(register.error, t);

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="register-form">
      <TextField label={t("core.auth.name")} name="name" autoComplete="name" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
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
        hint={t("core.auth.passwordHint")}
        type="password"
        name="password"
        autoComplete="new-password"
        required
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      {failure ? (
        <p role="alert" className="text-sm text-danger" data-testid="register-error">
          {failure}
        </p>
      ) : null}
      <Button type="submit" disabled={pending || name.trim().length === 0}>
        {pending ? t("core.auth.creatingAccount") : t("core.auth.createAccount")}
      </Button>
    </form>
  );
}
