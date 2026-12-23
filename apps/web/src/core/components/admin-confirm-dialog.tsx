import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useConfirmAdmin } from "@fogarr/core/client";
import { PASSWORD_MAX_LENGTH } from "@fogarr/core/contract";
import { errorCode } from "@/core/api";
import { ConfirmDialog, TextField } from "@/ui";
import { ErrorNote } from "./admin-parts";
import { useSignInAgain } from "./use-sign-in-again";

/** ¿Pide el servidor confirmar antes quién eres? No es un fallo que enseñar: lo resuelve el diálogo. */
export function needsConfirmation(error: unknown): boolean {
  return errorCode(error) === "CONFIRMATION_REQUIRED";
}

/**
 * Se abre cuando una acción delicada responde que falta confirmar (RF-NUC-18). Con la contraseña
 * buena llama a `onConfirmed`, que repite la acción. Quien no tiene contraseña (solo SSO) vuelve a
 * entrar por su proveedor y regresa a esta página. Quien decide es siempre el servidor.
 */
export function AdminConfirmDialog({ error, onConfirmed, onCancel }: { error: unknown; onConfirmed(): void; onCancel(): void }) {
  const t = useTranslations();
  const confirm = useConfirmAdmin();
  const [password, setPassword] = useState("");
  const signInAgain = useSignInAgain();
  const bySignIn = (error as { data?: { method?: unknown } } | null)?.data?.method === "signIn";

  function clear(): void {
    setPassword("");
    signInAgain.reset();
    confirm.reset();
  }

  function submit(event?: FormEvent): void {
    event?.preventDefault();
    if (password === "" || confirm.isPending) return;
    confirm.mutate(
      { password },
      {
        onSuccess: () => {
          clear();
          onConfirmed();
        },
        onError: () => setPassword(""),
      },
    );
  }

  return (
    <ConfirmDialog
      open={needsConfirmation(error)}
      title={t("core.admin.confirm.title")}
      confirmLabel={t(bySignIn ? "core.admin.confirm.signIn" : "core.admin.confirm.submit")}
      cancelLabel={t("common.cancel")}
      pending={confirm.isPending || signInAgain.leaving}
      confirmDisabled={!bySignIn && password === ""}
      onConfirm={bySignIn ? () => void signInAgain.start() : submit}
      onCancel={() => {
        clear();
        onCancel();
      }}
    >
      {bySignIn ? (
        <>
          <p data-testid="admin-confirm-sign-in">{t("core.admin.confirm.signInBody")}</p>
          {signInAgain.failed ? (
            <p role="alert" className="text-danger">
              {t("core.admin.confirm.signInFailed")}
            </p>
          ) : null}
        </>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={submit} data-testid="admin-confirm">
          <p>{t("core.admin.confirm.body")}</p>
          <TextField
            label={t("core.admin.confirm.password")}
            type="password"
            name="admin-confirm-password"
            autoComplete="current-password"
            required
            maxLength={PASSWORD_MAX_LENGTH}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          {confirm.isError ? <ErrorNote error={confirm.error} testId="admin-confirm-error" /> : null}
        </form>
      )}
    </ConfirmDialog>
  );
}
