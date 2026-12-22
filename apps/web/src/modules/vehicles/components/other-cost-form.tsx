import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { otherCostCreateInput, otherCostUpdateInput, useOtherCostForm } from "@fogarr/module-vehicles/client/use-other-cost-form";
import { useCreateOtherCost, useUpdateOtherCost } from "@fogarr/module-vehicles/client/use-other-costs";
import type { OtherCostDetail } from "@fogarr/module-vehicles/contract";
import { VEHICLE_OTHER_COST_KINDS, type VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField, TextField } from "@/ui";
import { RecordCost, useRecordCost } from "./cost";
import { AmountField, DateField, FormActions, OdometerField } from "./fields";
import { PendingFiles } from "./files";
import { useFormat, useVehiclesConfig } from "./shared";

/** Aparcamiento, peaje, lavado… (RF-VEH-29). */
export function OtherCostForm({ household, vehicle, record, onSaved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; record?: OtherCostDetail; onSaved(saved: OtherCostDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const { settings } = useVehiclesConfig(household.id);
  const create = useCreateOtherCost();
  const update = useUpdateOtherCost();
  const mutation = record ? update : create;
  const form = useOtherCostForm({ today, record, decimal, kindLabel: (kind) => t(`vehicles.otherCostKind.${kind}`) });
  const { draft } = form;
  const cost = useRecordCost({ household, amountText: draft.amount, date: draft.costDate, cost: record?.cost, createByDefault: settings.createExpenseByDefault.otherCost });
  const [receipts, setReceipts] = useState<readonly Attachment[]>([]);
  const [shown, setShown] = useState(false);
  const problem = form.problem ? t(`vehicles.otherCosts.error.${form.problem}`) : cost.problem;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setShown(problem !== null);
    if (problem !== null) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    if (!record) {
      create.mutate({ ...target, ...otherCostCreateInput(draft, cost.options), ...(receipts.length > 0 ? { receiptAttachmentIds: receipts.map((file) => file.id) } : {}) }, { onSuccess: onSaved });
      return;
    }
    const changes = otherCostUpdateInput(draft, record, cost.options);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ ...target, otherCostId: record.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="other-cost-form">
      <Card>
        <SelectField
          label={t("vehicles.otherCosts.field.kind")}
          value={draft.kind}
          options={VEHICLE_OTHER_COST_KINDS.map((value) => ({ value, label: t(`vehicles.otherCostKind.${value}`) }))}
          onChange={(event) => form.set({ kind: VEHICLE_OTHER_COST_KINDS.find((value) => value === event.target.value) ?? "OTHER" })}
        />
        <TextField label={t("vehicles.otherCosts.field.description")} value={draft.description} maxLength={200} required autoComplete="off" onChange={(event) => form.set({ description: event.target.value })} />
        <DateField label={t("vehicles.otherCosts.field.costDate")} value={draft.costDate} max={today} required onChange={(costDate) => form.set({ costDate })} />
        {vehicle.tracksOdometer ? <OdometerField hint={t("vehicles.otherCosts.field.odometerHint")} value={draft.odometer} onChange={(odometer) => form.set({ odometer })} /> : null}
      </Card>
      <Card>
        <AmountField householdId={household.id} value={draft.amount} required disabled={cost.field.locked !== null} onChange={(amount) => form.set({ amount })} />
        <RecordCost cost={{ ...cost, dropsExpense: false }} />
        {record ? null : <PendingFiles household={household} label={t("vehicles.otherCosts.addReceipt")} camera files={receipts} onChange={setReceipts} />}
      </Card>
      <FormActions problem={shown ? problem : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
