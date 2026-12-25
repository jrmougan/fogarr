import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useChangeEmail, useSendEmailVerification, useServerMeta } from "@fogarr/core/client";
import type { AccountSecurity } from "@fogarr/core/contract";
import { errorStatus, failureText, retryAfterMinutes } from "@/core/api";
import { Button, Card, TextField } from "@/ui";
import { QueryNote } from "./admin-parts";
import { IdentityProofField, useIdentityProof } from "./identity-proof";
import { useOneShot } from "./use-one-shot";

type AccountEmail = NonNullable<AccountSecurity["email"]>;

function EmailError({ error }: { error: unknown }) {
  const t = useTranslations();
  const minutes = retryAfterMinutes(error);
  const status = errorStatus(error);
  return (
    <p role="alert" className="text-sm wrap-anywhere text-danger" data-testid="email-error">
      {minutes !== null
        ? t("core.account.emailSection.wait", { minutes })
        : status === 429
          ? t("core.auth.tooManyAttempts")
          : status === 400 || status === 422
            ? t("errors.VALIDATION_ERROR")
            : failureText(error, t)}
    </p>
  );
}

/**
 * El correo de la cuenta: si está verificado (RF-NUC-176) y cambiarlo (RF-NUC-177). Las dos cosas van por
 * enlaces que llegan al correo: si la instancia no lo envía, solo se enseña la dirección y se dice por qué.
 */
export function EmailCard({ email }: { email: AccountEmail }) {
  const t = useTranslations();
  const meta = useServerMeta();
  const verify = useSendEmailVerification();
  const [changing, setChanging] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const wasChanging = useRef(false);
  const mail = meta.data?.features.mail === true;
  const { address, verified, pendingAddress } = email;

  // Al cerrar el formulario, el control que tenía el foco ya no existe.
  useEffect(() => {
    if (wasChanging.current && !changing) openButton.current?.focus();
    wasChanging.current = changing;
  }, [changing]);

  return (
    <Card title={t("core.account.emailSection.title")}>
      <div className="flex flex-col gap-3" data-testid="account-email">
        <p className="font-medium wrap-anywhere">{address ?? t("core.account.emailSection.none")}</p>
        {meta.data && !mail ? <p className="text-sm text-muted">{t("core.account.emailSection.noMail")}</p> : null}
        {mail && address ? (
          <p className="text-sm font-medium" data-testid="email-status" data-verified={verified}>
            {t(verified ? "core.account.emailSection.verified" : "core.account.emailSection.unverified")}
          </p>
        ) : null}
        {mail && address && !verified ? (
          <>
            <p className="text-sm text-muted">{t("core.account.emailSection.unverifiedHint")}</p>
            {/* Siempre montado: un lector de pantalla anuncia el cambio. */}
            <output className="text-sm wrap-anywhere empty:hidden" data-testid="email-verify-sent">
              {verify.isSuccess ? t("core.account.emailSection.verifySent", { email: address }) : ""}
            </output>
            {verify.isError ? <EmailError error={verify.error} /> : null}
            <Button
              variant="secondary"
              className="self-start"
              disabled={verify.isPending}
              onClick={() => {
                if (!verify.isPending) verify.mutate({});
              }}
              data-testid="email-verify"
            >
              {t(verify.isPending ? "core.account.emailSection.sending" : "core.account.emailSection.verify")}
            </Button>
          </>
        ) : null}
        {mail ? (
          <>
            {/* Recién pedido ya lo dice el mensaje de abajo. */}
            {pendingAddress && pendingAddress !== sentTo ? (
              <p className="text-sm wrap-anywhere" data-testid="email-pending">
                {t("core.account.emailSection.pending", { email: pendingAddress })}
              </p>
            ) : null}
            <output className="text-sm wrap-anywhere empty:hidden" data-testid="email-change-sent">
              {sentTo !== null && sentTo !== address ? t("core.account.emailSection.changeSent", { email: sentTo }) : ""}
            </output>
            {changing ? (
              <ChangeEmailForm
                onSent={(to) => {
                  setSentTo(to);
                  setChanging(false);
                }}
                onCancel={() => setChanging(false)}
              />
            ) : (
              <Button
                ref={openButton}
                variant="secondary"
                className="self-start"
                onClick={() => {
                  setSentTo(null);
                  setChanging(true);
                }}
                data-testid="email-change-open"
              >
                {t("core.account.emailSection.change")}
              </Button>
            )}
          </>
        ) : null}
      </div>
    </Card>
  );
}

function ChangeEmailForm({ onSent, onCancel }: { onSent(email: string): void; onCancel(): void }) {
  const t = useTranslations();
  const change = useChangeEmail();
  const proof = useIdentityProof();
  const { pending, run } = useOneShot();
  const [address, setAddress] = useState("");
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const known = proof.check.data !== undefined;
  // Volver a entrar sale de esta página: hasta entonces no se pide nada que se fuera a perder.
  const mustSignIn = proof.bySignIn && !proof.ready;

  useEffect(() => {
    if (known) addressInput.current?.focus();
  }, [known]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending || !proof.ready) return;
    setFailure(null);
    const to = address.trim().toLowerCase();
    const result = await run(change, { email: to, ...proof.input });
    if (result.ok) {
      proof.setPassword("");
      onSent(to);
    } else {
      proof.failed(result.error);
      setFailure({ error: result.error });
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="email-change-form">
      <p className="text-sm text-muted">{t("core.account.emailSection.changeIntro")}</p>
      {known ? null : <QueryNote query={proof.check} />}
      {known && !mustSignIn ? (
        <TextField
          ref={addressInput}
          label={t("core.account.emailSection.newEmail")}
          type="email"
          name="new-email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      ) : null}
      <IdentityProofField proof={proof} disabled={pending} />
      {failure ? <EmailError error={failure.error} /> : null}
      <div className="flex flex-wrap gap-3">
        {known && !mustSignIn ? (
          <Button type="submit" disabled={pending}>
            {t(pending ? "core.account.emailSection.sending" : "core.account.emailSection.submit")}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={pending} onClick={onCancel}>
          {t("core.account.emailSection.cancel")}
        </Button>
      </div>
    </form>
  );
}
