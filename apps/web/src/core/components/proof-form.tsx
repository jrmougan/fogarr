import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { PASSWORD_MAX_LENGTH } from "@fogarr/core/contract";
import { errorCode } from "@/core/api";
import { Button, TextField } from "@/ui";
import { useSecurityErrorText } from "./use-one-shot";

export interface ProofFormProps {
  intro: string;
  submitLabel: string;
  /** Pide también un código del segundo factor (o uno de recuperación). */
  withCode?: boolean;
  danger?: boolean;
  pending: boolean;
  /** Texto con el que se abre, si se vuelve aquí por un fallo posterior. */
  initialError?: string | null;
  /** Devuelve el error, o `null` si ha ido bien (y entonces quien llama cierra el formulario). */
  onSubmit(proof: { password: string; code: string }): Promise<unknown>;
  onCancel(): void;
}

/** Contraseña (y código) para cambiar la seguridad de la cuenta. Nada sale del estado del formulario. */
export function ProofForm({ intro, submitLabel, withCode = false, danger = false, pending, initialError = null, onSubmit, onCancel }: ProofFormProps) {
  const t = useTranslations();
  const errorTextOf = useSecurityErrorText();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [failure, setFailure] = useState(initialError);
  const passwordInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => passwordInput.current?.focus(), []);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setFailure(null);
    const error = await onSubmit({ password, code: code.trim() });
    if (error === null) return;
    setFailure(errorTextOf(error));
    setCode("");
    // Con la contraseña buena y el código malo solo hay que repetir el código.
    if (errorCode(error) === "TWO_FACTOR_CODE_INVALID") {
      codeInput.current?.focus();
    } else {
      setPassword("");
      passwordInput.current?.focus();
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="security-proof">
      <p className="text-sm text-muted">{intro}</p>
      <TextField
        ref={passwordInput}
        label={t("core.twoFactor.password")}
        type="password"
        name="proof-password"
        autoComplete="current-password"
        required
        maxLength={PASSWORD_MAX_LENGTH}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      {withCode ? (
        <TextField
          ref={codeInput}
          label={t("core.twoFactor.proofCode")}
          hint={t("core.twoFactor.proofCodeHint")}
          name="proof-code"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          required
          minLength={6}
          maxLength={40}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      ) : null}
      {failure ? (
        <p role="alert" className="text-sm text-danger" data-testid="security-proof-error">
          {failure}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" variant={danger ? "danger" : "primary"} disabled={pending}>
          {pending ? t("core.twoFactor.working") : submitLabel}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => onCancel()}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}
