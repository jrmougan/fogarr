import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useConfirmTwoFactor, useDisableTwoFactor, useRegenerateRecoveryCodes, useStartTwoFactor } from "@fogarr/core/client";
import type { AccountSecurity, TwoFactorStartOutput } from "@fogarr/core/contract";
import { errorCode } from "@/core/api";
import { Button, Card, QrCode, TextField } from "@/ui";
import { ProofForm } from "./proof-form";
import { RecoveryCodes } from "./recovery-codes";
import { useOneShot, useSecurityErrorText } from "./use-one-shot";

/** Con estos códigos de recuperación o menos, se avisa de forma destacada. */
const LOW_CODES = 3;

type Flow =
  | { step: "idle"; message?: string }
  | { step: "password"; error?: string }
  | { step: "scan"; setup: TwoFactorStartOutput }
  | { step: "codes"; codes: readonly string[]; message: string }
  | { step: "regenerate" }
  | { step: "disable" };

/**
 * Verificación en dos pasos (RF-NUC-15): activar (contraseña → QR y código → códigos de
 * recuperación), generar códigos nuevos y desactivar. El secreto y los códigos viven solo en
 * el estado de esta tarjeta: al terminar o salir de la página desaparecen del navegador.
 */
export function TwoFactorCard({ security }: { security: AccountSecurity }) {
  const t = useTranslations();
  const start = useStartTwoFactor();
  const regenerate = useRegenerateRecoveryCodes();
  const disable = useDisableTwoFactor();
  const { pending, run } = useOneShot();
  const [flow, setFlow] = useState<Flow>({ step: "idle" });
  const status = useRef<HTMLParagraphElement>(null);
  const { enabled, recoveryCodesLeft } = security.twoFactor;
  const low = enabled && recoveryCodesLeft <= LOW_CODES;

  /** Vuelve al resumen y deja el foco en el estado: el control que lo tenía ya no existe. */
  function close(message?: string): void {
    setFlow(message ? { step: "idle", message } : { step: "idle" });
    status.current?.focus();
  }

  return (
    <Card title={t("core.twoFactor.title")}>
      <div className="flex flex-col gap-3" data-testid="two-factor">
        <p className="text-sm text-muted">{t("core.twoFactor.intro")}</p>
        <p ref={status} tabIndex={-1} className="font-medium" data-testid="two-factor-status" data-enabled={enabled}>
          {t(enabled ? "core.twoFactor.statusOn" : "core.twoFactor.statusOff")}
        </p>
        {enabled && flow.step !== "codes" ? (
          <div className={low ? "rounded-card border border-danger p-3 text-sm text-danger" : "text-sm text-muted"} data-testid="recovery-codes-left" data-low={low}>
            <p className={low ? "font-semibold" : undefined}>{t("core.twoFactor.codesLeft", { count: recoveryCodesLeft })}</p>
            {low ? <p>{t("core.twoFactor.codesLow")}</p> : null}
          </div>
        ) : null}
        {flow.step === "idle" && flow.message ? (
          <output className="text-sm text-muted" data-testid="two-factor-message">
            {flow.message}
          </output>
        ) : null}

        {flow.step === "idle" && enabled ? (
          <div className="flex flex-wrap gap-3">
            <Button variant="secondary" onClick={() => setFlow({ step: "regenerate" })}>
              {t("core.twoFactor.regenerate")}
            </Button>
            <Button variant="secondary" onClick={() => setFlow({ step: "disable" })}>
              {t("core.twoFactor.disable")}
            </Button>
          </div>
        ) : null}
        {flow.step === "idle" && !enabled && security.hasPassword ? (
          <Button className="self-start" onClick={() => setFlow({ step: "password" })}>
            {t("core.twoFactor.activate")}
          </Button>
        ) : null}
        {flow.step === "idle" && !enabled && !security.hasPassword ? (
          <p className="text-sm" data-testid="two-factor-no-password">
            {t("core.twoFactor.noPassword")}
          </p>
        ) : null}

        {flow.step === "password" ? (
          <ProofForm
            intro={t("core.twoFactor.passwordStep")}
            submitLabel={t("core.twoFactor.continue")}
            pending={pending}
            initialError={flow.error ?? null}
            onCancel={close}
            onSubmit={async ({ password }) => {
              const result = await run(start, { password });
              if (!result.ok) return result.error;
              setFlow({ step: "scan", setup: result.data });
              return null;
            }}
          />
        ) : null}
        {flow.step === "scan" ? (
          <ScanStep
            setup={flow.setup}
            onCancel={close}
            onRestart={(error) => setFlow({ step: "password", error })}
            onConfirmed={(codes, message) => setFlow({ step: "codes", codes, message })}
          />
        ) : null}
        {flow.step === "codes" ? <RecoveryCodes codes={flow.codes} message={flow.message} onDone={close} /> : null}
        {flow.step === "regenerate" ? (
          <ProofForm
            intro={t("core.twoFactor.regenerateIntro")}
            submitLabel={t("core.twoFactor.regenerate")}
            withCode
            pending={pending}
            onCancel={close}
            onSubmit={async (proof) => {
              const result = await run(regenerate, proof);
              if (!result.ok) return result.error;
              setFlow({ step: "codes", codes: result.data.recoveryCodes, message: t("core.twoFactor.regenerated") });
              return null;
            }}
          />
        ) : null}
        {flow.step === "disable" ? (
          <ProofForm
            intro={t("core.twoFactor.disableIntro")}
            submitLabel={t("core.twoFactor.disableConfirm")}
            withCode
            danger
            pending={pending}
            onCancel={close}
            onSubmit={async (proof) => {
              const result = await run(disable, proof);
              if (!result.ok) return result.error;
              close(t("core.twoFactor.disabled"));
              return null;
            }}
          />
        ) : null}

        <p className="text-sm text-muted">{t("core.twoFactor.devicesNote")}</p>
        <div className="flex flex-wrap gap-x-3">
          <Link to="/account/devices" className="flex min-h-11 items-center text-sm text-primary underline">
            {t("core.twoFactor.reviewDevices")}
          </Link>
          <Link to="/account/api-keys" className="flex min-h-11 items-center text-sm text-primary underline">
            {t("core.twoFactor.reviewApiKeys")}
          </Link>
        </div>
      </div>
    </Card>
  );
}

interface ScanStepProps {
  setup: TwoFactorStartOutput;
  onCancel(): void;
  /** La activación pendiente ya no sirve: hay que volver a pedir la contraseña. */
  onRestart(error: string): void;
  onConfirmed(codes: readonly string[], message: string): void;
}

/** El QR (y el secreto para teclearlo) con el código que confirma que la aplicación lo tiene. */
function ScanStep({ setup, onCancel, onRestart, onConfirmed }: ScanStepProps) {
  const t = useTranslations();
  const confirm = useConfirmTwoFactor();
  const { pending, run } = useOneShot();
  const errorTextOf = useSecurityErrorText();
  const [code, setCode] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setFailure(null);
    const result = await run(confirm, { code: code.replace(/\s/g, "") });
    if (result.ok) return onConfirmed(result.data.recoveryCodes, t("core.twoFactor.enabled", { count: result.data.revokedSessions }));
    if (errorCode(result.error) === "TWO_FACTOR_NOT_STARTED") return onRestart(errorTextOf(result.error));
    setCode("");
    setFailure(errorTextOf(result.error));
    input.current?.focus();
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="two-factor-scan">
      <p className="text-sm text-muted">{t("core.twoFactor.scanStep")}</p>
      <div className="flex justify-center">
        <QrCode value={setup.otpauthUri} label={t("core.twoFactor.qrAlt")} />
      </div>
      <p className="text-sm text-muted">
        {t("core.twoFactor.secret")}:{" "}
        <code className="font-semibold break-words text-text" data-testid="two-factor-secret">
          {setup.secret.replace(/(.{4})(?=.)/g, "$1 ")}
        </code>
      </p>
      <TextField
        ref={input}
        label={t("core.twoFactor.code")}
        hint={t("core.twoFactor.codeHint")}
        name="totp"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        minLength={6}
        maxLength={10}
        value={code}
        onChange={(event) => setCode(event.target.value)}
      />
      {failure ? (
        <p role="alert" className="text-sm text-danger" data-testid="two-factor-scan-error">
          {failure}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? t("core.twoFactor.working") : t("core.twoFactor.confirm")}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => onCancel()}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}
