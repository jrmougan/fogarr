import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useListProposals } from "@fogarr/core/client";
import { LIST_PROPOSAL_QUANTITY_MAX, LIST_PROPOSAL_TEXT_MAX, type ListProposal, type ListProposalTarget } from "@fogarr/core/contract";
import { useAddSupplyToList } from "@fogarr/module-pets/client/use-restock";
import type { Supply } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, ConfirmDialog, Icon, SelectField, TextField } from "@/ui";
import { ErrorNote, linkClass, mayDo } from "./shared";
import { useSupplyText } from "./supply-text";

/** Confirmación (RF-MAS-93 b): texto, cantidad y lista ya rellenos. Hasta confirmar no se escribe nada. */
function RestockDialog({ household, supply, proposal, targets, onAdded, onClose }: { household: HouseholdView; supply: Supply; proposal: ListProposal | undefined; targets: readonly ListProposalTarget[]; onAdded(list: ListProposalTarget): void; onClose(): void }) {
  const t = useTranslations();
  const { amount } = useSupplyText(household);
  const { add, cancel } = useAddSupplyToList({ householdId: household.id, supplyId: supply.id, pendingProposalId: supply.pendingProposalId });
  const [text, setText] = useState(() => proposal?.text ?? supply.name.slice(0, LIST_PROPOSAL_TEXT_MAX));
  const [quantity, setQuantity] = useState(() => proposal?.quantity ?? (supply.packageQuantity === null ? "" : amount(supply.packageQuantity, supply.packageUnit)));
  const [listId, setListId] = useState(() => (targets.find((target) => target.isDefault) ?? targets[0])?.listId ?? "");
  const list = targets.find((target) => target.listId === listId);
  const name = text.trim();
  return (
    <ConfirmDialog
      open
      title={t("pets.supplies.addTitle")}
      confirmLabel={t("pets.supplies.addConfirm")}
      cancelLabel={t("common.cancel")}
      pending={add.isPending}
      confirmDisabled={!list || name === "" || add.data === "UNAVAILABLE"}
      onCancel={() => {
        cancel();
        onClose();
      }}
      onConfirm={() => {
        if (list && name) add.mutate({ listId: list.listId, text: name, quantity: quantity.trim() || null }, { onSuccess: (result) => result === "ADDED" && onAdded(list) });
      }}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="restock-dialog">
        <TextField label={t("pets.supplies.addText")} value={text} maxLength={LIST_PROPOSAL_TEXT_MAX} required onChange={(event) => setText(event.target.value)} />
        <TextField label={t("pets.supplies.addQuantity")} value={quantity} maxLength={LIST_PROPOSAL_QUANTITY_MAX} onChange={(event) => setQuantity(event.target.value)} />
        {targets.length > 0 ? <SelectField label={t("pets.supplies.addTarget")} value={listId} options={targets.map((target) => ({ value: target.listId, label: target.name }))} onChange={(event) => setListId(event.target.value)} /> : <p>{t("pets.supplies.noTargets")}</p>}
        {add.data === "DECIDED" || add.data === "UNAVAILABLE" ? (
          <p role="alert" className="text-danger" data-testid="restock-notice">
            {t(add.data === "DECIDED" ? "pets.supplies.alreadyDecided" : "pets.supplies.listsOff")}
          </p>
        ) : null}
        <ErrorNote error={add.error} />
      </div>
    </ConfirmDialog>
  );
}

/**
 * «Añadir a la lista» (RF-MAS-93): sin Listas activo, sin permiso o sin poder decidir propuestas, no hay
 * botón. La que espera respuesta se dice en su suministro.
 */
export function RestockAction({ household, supply }: { household: HouseholdView; supply: Supply }) {
  const t = useTranslations();
  const offered = supply.canRequestRestock && supply.isActive && mayDo(household, "pets.supply.recordPurchase");
  // El núcleo dice a qué listas puede añadir este miembro.
  const proposals = useListProposals(household.id, { enabled: offered });
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<ListProposalTarget | null>(null);
  return (
    <>
      {supply.pendingProposalId ? (
        <p className="text-sm" data-testid="supply-proposal">
          {t("pets.supplies.pendingProposal")}
        </p>
      ) : null}
      {offered && proposals.data?.canDecide ? (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            setAdded(null);
            setOpen(true);
          }}
          data-testid="supply-add-to-list"
        >
          <Icon name="ShoppingCart" />
          {t("pets.supplies.addToList")}
        </Button>
      ) : null}
      <output className="text-sm empty:hidden" data-testid="supply-added">
        {added ? (
          <>
            {t("pets.supplies.added")}{" "}
            <Link to="/h/$householdId/lists/$listId" params={{ householdId: household.id, listId: added.listId }} className={linkClass}>
              {added.name}
            </Link>
          </>
        ) : null}
      </output>
      {open && proposals.data ? (
        <RestockDialog
          household={household}
          supply={supply}
          proposal={proposals.data.items.find((item) => item.id === supply.pendingProposalId)}
          targets={proposals.data.targets}
          onClose={() => setOpen(false)}
          onAdded={(list) => {
            setAdded(list);
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
