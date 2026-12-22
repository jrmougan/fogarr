import { useState } from "react";
import { useTranslations } from "use-intl";
import { useRemoveVehicle } from "@fogarr/module-vehicles/client/use-vehicles";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { ExpenseDocumentsNotice } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, CheckboxField, ConfirmDialog, TextField } from "@/ui";
import { ErrorNote, mayDo } from "./shared";

/** Borrado definitivo (RF-VEH-05): solo quien puede, y escribiendo el nombre. */
export function RemoveVehicleSection({ household, vehicle, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; onRemoved(): void }) {
  const t = useTranslations();
  const remove = useRemoveVehicle();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [deleteExpenses, setDeleteExpenses] = useState(false);
  if (!vehicle.canRemove || !mayDo(household, "vehicles.vehicle.delete")) return null;
  const withExpenses = household.modules.includes("expenses");
  return (
    <section className="flex flex-col gap-2" data-testid="vehicle-remove-section">
      <h2 className="text-base font-semibold">{t("vehicles.remove.title")}</h2>
      <p className="text-sm text-muted">{t(vehicle.archivedAt === null ? "vehicles.remove.hintArchive" : "vehicles.remove.hint")}</p>
      <Button variant="danger" className="self-start" onClick={() => setOpen(true)} data-testid="vehicle-remove">
        {t("vehicles.remove.action")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("vehicles.remove.confirm", { name: vehicle.name })}
        confirmLabel={t("vehicles.remove.action")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        confirmDisabled={name.trim() !== vehicle.name.trim()}
        onCancel={() => {
          setOpen(false);
          setName("");
          setDeleteExpenses(false);
          remove.reset();
        }}
        onConfirm={() => remove.mutate({ householdId: household.id, vehicleId: vehicle.id, confirmName: name.trim(), ...(withExpenses ? { deleteExpenses } : {}) }, { onSuccess: onRemoved })}
      >
        <p>{t("vehicles.remove.lost")}</p>
        {withExpenses ? (
          <>
            <CheckboxField label={t("vehicles.remove.deleteExpenses")} description={t(deleteExpenses ? "vehicles.remove.deleteExpensesHint" : "vehicles.remove.keepExpensesHint")} checked={deleteExpenses} onChange={(event) => setDeleteExpenses(event.target.checked)} />
            {deleteExpenses ? <ExpenseDocumentsNotice several count={vehicle.expenseDocumentCount} /> : null}
            <p>{t("vehicles.remove.allocated")}</p>
          </>
        ) : null}
        <TextField label={t("vehicles.remove.typeName", { name: vehicle.name })} value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </section>
  );
}
