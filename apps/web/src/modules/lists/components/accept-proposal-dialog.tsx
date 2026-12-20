import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { LIST_PROPOSAL_QUANTITY_MAX, type ListProposal, type ListProposalTarget } from "@fogarr/core/contract";
import { useListSnapshot } from "@fogarr/module-lists/client/use-lists";
import { findPendingDuplicate } from "@fogarr/module-lists/domain/normalize";
import { ITEM_NAME_MAX } from "@fogarr/module-lists/domain/types";
import { ConfirmDialog, SelectField, TextField } from "@/ui";

/** Lista de destino por defecto: la abierta si es un destino; si no, la predeterminada (RF-NUC-171 b). */
export function defaultTarget(targets: readonly ListProposalTarget[], preferredListId?: string): string | null {
  if (preferredListId && targets.some((target) => target.listId === preferredListId)) return preferredListId;
  return (targets.find((target) => target.isDefault) ?? targets[0])?.listId ?? null;
}

export interface AcceptValues {
  listId: string;
  text: string;
  quantity: string | null;
}

/** Aviso no bloqueante: la lista elegida ya tiene ese elemento pendiente (RF-LIS-36 CA7). */
function DuplicateNotice({ householdId, listId, name }: { householdId: string; listId: string; name: string }) {
  const t = useTranslations();
  const snapshot = useListSnapshot(householdId, listId);
  const duplicate = snapshot.data ? findPendingDuplicate(snapshot.data.items, name) : null;
  if (!duplicate) return null;
  return (
    <output className="block text-text" data-testid="proposal-duplicate">
      {t("lists.detail.duplicate", { name: duplicate.name })}
    </output>
  );
}

/**
 * Confirmación de una propuesta (RF-LIS-36 CA3, CA7 y CA8): texto, cantidad y lista de destino,
 * ya rellenos y corregibles. Sin destinos lo dice y ofrece crear una lista; un error del
 * servidor se enseña aquí y la propuesta sigue pendiente.
 */
export function AcceptProposalDialog({
  householdId,
  proposal,
  targets,
  preferredListId,
  canCreateList,
  onCreateList,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  householdId: string;
  proposal: ListProposal;
  targets: readonly ListProposalTarget[];
  preferredListId?: string | undefined;
  canCreateList: boolean;
  /** Abre el alta de lista en la misma página; sin él, el enlace lleva al índice. */
  onCreateList?: (() => void) | undefined;
  pending: boolean;
  error: string | null;
  onConfirm(values: AcceptValues): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const [text, setText] = useState(proposal.text);
  const [quantity, setQuantity] = useState(proposal.quantity ?? "");
  const [listId, setListId] = useState(() => defaultTarget(targets, preferredListId));
  const name = text.trim();
  const chosen = listId !== null && targets.some((target) => target.listId === listId) ? listId : null;

  return (
    <ConfirmDialog
      open
      title={t("lists.proposals.dialogTitle")}
      confirmLabel={t("lists.proposals.confirm")}
      cancelLabel={t("common.cancel")}
      pending={pending}
      confirmDisabled={chosen === null || name === ""}
      onCancel={onCancel}
      onConfirm={() => {
        if (chosen === null || name === "") return;
        const trimmed = quantity.trim();
        onConfirm({ listId: chosen, text: name, quantity: trimmed === "" ? null : trimmed });
      }}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="accept-proposal">
        <TextField label={t("lists.proposals.text")} value={text} maxLength={ITEM_NAME_MAX} required onChange={(event) => setText(event.target.value)} />
        <TextField label={t("lists.proposals.quantity")} value={quantity} maxLength={LIST_PROPOSAL_QUANTITY_MAX} onChange={(event) => setQuantity(event.target.value)} />
        {targets.length > 0 ? (
          <SelectField
            label={t("lists.proposals.target")}
            value={chosen ?? ""}
            options={targets.map((target) => ({ value: target.listId, label: target.name }))}
            onChange={(event) => setListId(event.target.value)}
          />
        ) : (
          <div className="flex flex-col gap-1" data-testid="proposal-no-targets">
            <p>{t("lists.proposals.noTargets")}</p>
            {canCreateList && onCreateList ? (
              <button type="button" onClick={onCreateList} className="self-start text-primary hover:underline">
                {t("lists.proposals.createList")}
              </button>
            ) : null}
            {canCreateList && !onCreateList ? (
              <Link to="/h/$householdId/lists" params={{ householdId }} className="self-start text-primary hover:underline">
                {t("lists.proposals.createList")}
              </Link>
            ) : null}
          </div>
        )}
        {chosen !== null && name !== "" ? <DuplicateNotice householdId={householdId} listId={chosen} name={name} /> : null}
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
