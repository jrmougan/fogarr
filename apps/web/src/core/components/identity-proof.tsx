import { useState } from "react";
import { useTranslations } from "use-intl";
import { useAccountRemovalCheck } from "@fogarr/core/client";
import { PASSWORD_MAX_LENGTH } from "@fogarr/core/contract";
import { errorCode } from "@/core/api";
import { Button, TextField } from "@/ui";
import { useSignInAgain } from "./use-sign-in-again";

/**
 * Demostrar quién eres antes de borrar la cuenta (RF-NUC-17) o un hogar (RF-NUC-28): la contraseña, que
 * viaja con esa petición y no se guarda, o, en una cuenta que no tiene, haber entrado hace poco. El
 * método lo dice `me.removalCheck`; quien decide es siempre el servidor.
 */
export function useIdentityProof() {
  const check = useAccountRemovalCheck();
  const [password, setPassword] = useState("");
  const bySignIn = check.data?.method === "signIn";
  return {
    check,
    bySignIn,
    password,
    setPassword,
    ready: check.data !== undefined && (bySignIn ? check.data.recentlySignedIn : password !== ""),
    /** Lo que se añade a la entrada de la petición. */
    input: bySignIn ? {} : { password },
    /** Tras un fallo: la contraseña no se queda escrita y, si el método ha cambiado, se vuelve a preguntar. */
    failed(error: unknown): void {
      setPassword("");
      if (errorCode(error) !== "PASSWORD_INCORRECT") void check.refetch();
    },
  };
}

export type IdentityProof = ReturnType<typeof useIdentityProof>;

export function IdentityProofField({ proof, disabled = false }: { proof: IdentityProof; disabled?: boolean }) {
  const t = useTranslations();
  const signInAgain = useSignInAgain();
  if (!proof.check.data) return null;
  if (!proof.bySignIn) {
    return (
      <TextField
        label={t("core.account.identity.password")}
        type="password"
        name="identity-password"
        autoComplete="current-password"
        required
        maxLength={PASSWORD_MAX_LENGTH}
        disabled={disabled}
        value={proof.password}
        onChange={(event) => proof.setPassword(event.target.value)}
      />
    );
  }
  if (proof.check.data.recentlySignedIn) {
    return (
      <p className="text-sm text-muted" data-testid="identity-recent">
        {t("core.account.identity.recent")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="identity-sign-in">
      <p className="text-sm">{t("core.account.identity.signInBody")}</p>
      {signInAgain.failed ? (
        <p role="alert" className="text-sm text-danger">
          {t("core.account.identity.signInFailed")}
        </p>
      ) : null}
      <Button variant="secondary" className="self-start" disabled={disabled || signInAgain.leaving} onClick={() => void signInAgain.start()}>
        {t("core.account.identity.signIn")}
      </Button>
    </div>
  );
}
