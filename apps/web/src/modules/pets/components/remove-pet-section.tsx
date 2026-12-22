import { useState } from "react";
import { useTranslations } from "use-intl";
import { useRemovePet } from "@fogarr/module-pets/client/use-pet-removal";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import { ExpenseDocumentsNotice } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, CheckboxField, ConfirmDialog, TextField } from "@/ui";
import { DocumentsNotice } from "./cost";
import { ErrorNote, isCurrentPet, mayDo } from "./shared";

/** Borrado definitivo (RF-MAS-09): solo quien puede, y escribiendo el nombre. Antes se recomienda cambiar su situación. */
export function RemovePetSection({ household, pet, onRemoved }: { household: HouseholdView; pet: PetDetail; onRemoved(): void }) {
  const t = useTranslations();
  const remove = useRemovePet();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [deleteExpenses, setDeleteExpenses] = useState(false);
  if (!pet.canDelete || !mayDo(household, "pets.pet.delete")) return null;
  const withExpenses = household.modules.includes("expenses");
  return (
    <section className="flex flex-col gap-2" data-testid="pet-remove-section">
      <h2 className="text-base font-semibold">{t("pets.remove.title")}</h2>
      <p className="text-sm text-muted">{t(isCurrentPet(pet) ? "pets.remove.hintStatus" : "pets.remove.hint")}</p>
      <Button variant="danger" className="self-start" onClick={() => setOpen(true)} data-testid="pet-remove">
        {t("pets.remove.action")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("pets.remove.confirm", { name: pet.name })}
        confirmLabel={t("pets.remove.action")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        confirmDisabled={name.trim() !== pet.name.trim()}
        onCancel={() => {
          setOpen(false);
          setName("");
          setDeleteExpenses(false);
          remove.reset();
        }}
        onConfirm={() => remove.mutate({ householdId: household.id, petId: pet.id, confirmName: name.trim(), ...(withExpenses ? { deleteExpenses } : {}) }, { onSuccess: onRemoved })}
      >
        <p>{t("pets.remove.lost")}</p>
        <DocumentsNotice count={pet.documentCount} />
        {isCurrentPet(pet) ? <p>{t("pets.remove.useStatus")}</p> : null}
        {withExpenses ? (
          <>
            <CheckboxField label={t("pets.remove.deleteExpenses")} description={t(deleteExpenses ? "pets.remove.deleteExpensesHint" : "pets.remove.keepExpensesHint")} checked={deleteExpenses} onChange={(event) => setDeleteExpenses(event.target.checked)} />
            {deleteExpenses ? <ExpenseDocumentsNotice several count={pet.expenseDocumentCount} /> : null}
            <p>{t("pets.remove.allocated")}</p>
          </>
        ) : null}
        <TextField label={t("pets.remove.typeName", { name: pet.name })} value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </section>
  );
}
