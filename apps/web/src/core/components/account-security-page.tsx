import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useAccountSecurity, useChangePassword } from "@fogarr/core/client";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type SsoError } from "@fogarr/core/contract";
import { api, errorCode, errorStatus, errorText, failureText } from "@/core/api";
import { Button, Card, CheckboxField, TextField } from "@/ui";
import { EmailCard } from "./email-card";
import { SessionsCard } from "./sessions-card";
import { SsoCard } from "./sso-card";
import { TwoFactorCard } from "./two-factor-card";

/**
 * Seguridad de la cuenta (`/account/security`): el correo (RF-NUC-176 y RF-NUC-177), la contraseña
 * (RF-NUC-13), la verificación en dos pasos (RF-NUC-15), si la instalación tiene proveedor el SSO
 * (RF-NUC-16), las sesiones abiertas (RF-NUC-14) y la entrada para borrar la cuenta (RF-NUC-17).
 */
export function AccountSecurityPage({ ssoError }: { ssoError: SsoError | null }) {
  const t = useTranslations();
  const { data, isPending, isError, error } = useAccountSecurity();
  const queryClient = useQueryClient();
  const twoFactorOn = data?.twoFactor.enabled;
  // Activar el segundo factor cierra las demás sesiones: la lista de abajo se vuelve a leer.
  const wasOn = useRef(twoFactorOn);
  useEffect(() => {
    if (wasOn.current === false && twoFactorOn) void queryClient.invalidateQueries({ queryKey: api.core.sessions.key() });
    wasOn.current = twoFactorOn;
  }, [queryClient, twoFactorOn]);
  return (
    <div className="flex flex-col gap-4">
      {data?.email ? <EmailCard email={data.email} /> : null}
      {/* Una cuenta creada con SSO no tiene contraseña que cambiar. */}
      {data?.hasPassword === false ? null : <PasswordCard />}
      {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {isError && !data ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(error, t)}
        </p>
      ) : null}
      {data ? <TwoFactorCard security={data} /> : null}
      {data?.sso.available ? <SsoCard security={data} ssoError={ssoError} /> : null}
      <SessionsCard />
      <Card title={t("core.account.removal.title")}>
        <p className="text-sm text-muted">{t("core.account.removal.entry")}</p>
        <Link to="/account/delete" className="flex min-h-11 items-center self-start text-sm text-danger underline" data-testid="account-delete-open">
          {t("core.account.removal.open")}
        </Link>
      </Card>
    </div>
  );
}

/**
 * Cambiar la contraseña (RF-NUC-13) con la actual. El servidor cierra el resto de sesiones;
 * esta sigue abierta. Las contraseñas no se guardan en ningún sitio de la web: los campos se
 * vacían al terminar, salga bien o mal. «Desvincular también todos los dispositivos» va
 * marcada por defecto.
 */
function PasswordCard() {
  const t = useTranslations();
  const change = useChangePassword();
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [closed, setClosed] = useState<number | null>(null);
  const [revokeDevices, setRevokeDevices] = useState(true);
  const [devices, setDevices] = useState<number | null>(null);
  const [apiKeys, setApiKeys] = useState<number | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (change.isPending) return;
    setClosed(null);
    setDevices(null);
    setApiKeys(null);
    setMismatch(next !== repeat);
    if (next !== repeat) return;
    try {
      const result = await change.mutateAsync({ currentPassword: current, newPassword: next, revokeDevices });
      void queryClient.invalidateQueries({ queryKey: api.core.sessions.key() });
      setClosed(result.revokedSessions);
      // Solo se menciona si de verdad se ha desvinculado alguno.
      setDevices(result.revokedDevices ? result.revokedDevices : null);
      setApiKeys(result.revokedApiKeys ? result.revokedApiKeys : null);
      setNext("");
      setRepeat("");
    } catch {
      // el error queda en `change.error`
    }
    setCurrent("");
  }

  const failure = mismatch
    ? t("core.account.passwordMismatch")
    : !change.isError
      ? null
      : errorStatus(change.error) === 429
        ? t("core.auth.tooManyAttempts")
        : errorStatus(change.error) === 400 || errorStatus(change.error) === 422
          ? t("errors.VALIDATION_ERROR")
          : errorCode(change.error) === "PASSWORD_INCORRECT"
            ? errorText(change.error)
            : failureText(change.error, t);

  return (
    <Card title={t("core.account.passwordTitle")}>
      <p className="text-sm text-muted">{t("core.account.passwordIntro")}</p>
      <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="account-password">
        <TextField
          label={t("core.account.currentPassword")}
          type="password"
          name="current-password"
          autoComplete="current-password"
          required
          maxLength={PASSWORD_MAX_LENGTH}
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
        />
        <TextField
          label={t("core.account.newPassword")}
          hint={t("core.auth.passwordHint")}
          type="password"
          name="new-password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={PASSWORD_MAX_LENGTH}
          value={next}
          onChange={(event) => setNext(event.target.value)}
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
        <CheckboxField
          label={t("core.account.revokeDevices")}
          description={t("core.account.revokeDevicesHint")}
          name="revoke-devices"
          checked={revokeDevices}
          onChange={(event) => setRevokeDevices(event.target.checked)}
        />
        {failure ? (
          <p role="alert" className="text-sm text-danger" data-testid="account-password-error">
            {failure}
          </p>
        ) : null}
        {closed !== null ? (
          <output className="text-sm text-muted" data-testid="account-password-changed">
            {t("core.account.passwordChanged", { count: closed })}
            {devices !== null ? ` · ${t("core.account.devicesRevoked", { count: devices })}` : ""}
            {apiKeys !== null ? ` · ${t("core.account.apiKeysRevoked", { count: apiKeys })}` : ""}
          </output>
        ) : null}
        <Button type="submit" className="self-start" disabled={change.isPending}>
          {change.isPending ? t("core.account.changingPassword") : t("core.account.changePassword")}
        </Button>
      </form>
    </Card>
  );
}
