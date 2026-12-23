import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { ConfirmDialog } from "@/ui";
import { QueryNote } from "./admin-parts";
import { IdentityProofField, useIdentityProof } from "./identity-proof";
import { useSecurityErrorText, type OneShotResult } from "./use-one-shot";

/**
 * Dar el rol de propietario, quitárselo a otra persona o expulsarla (RF-NUC-35): como ceder la propiedad,
 * pide quién eres. Se monta al abrirse, así que «has entrado hace poco» se pregunta entonces.
 */
export function OwnershipDialog({
  title,
  confirmLabel,
  children,
  pending,
  submit,
  onClose,
}: {
  title: string;
  confirmLabel: string;
  children: ReactNode;
  pending: boolean;
  submit(proof: { password?: string }): Promise<OneShotResult<unknown>>;
  onClose(): void;
}) {
  const t = useTranslations();
  const errorTextOf = useSecurityErrorText();
  const proof = useIdentityProof();
  const [failure, setFailure] = useState<string | null>(null);

  async function confirm(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    if (pending || !proof.ready) return;
    setFailure(null);
    const result = await submit(proof.input);
    if (result.ok) {
      proof.setPassword("");
      onClose();
      return;
    }
    setFailure(errorTextOf(result.error));
    proof.failed(result.error);
  }

  return (
    <ConfirmDialog
      open
      title={title}
      confirmLabel={confirmLabel}
      cancelLabel={t("common.cancel")}
      danger
      pending={pending}
      confirmDisabled={!proof.ready}
      onCancel={onClose}
      onConfirm={() => void confirm()}
    >
      {children}
      <form className="flex flex-col gap-3 text-text" onSubmit={(event) => void confirm(event)} data-testid="ownership-form">
        {proof.check.data ? <IdentityProofField proof={proof} disabled={pending} /> : <QueryNote query={proof.check} />}
        {failure ? (
          <p role="alert" className="text-danger" data-testid="ownership-error">
            {failure}
          </p>
        ) : null}
      </form>
    </ConfirmDialog>
  );
}
