import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { taxCreateInput, taxUpdateInput, useTaxForm } from "@fogarr/module-vehicles/client/use-tax-form";
import { useCreateTaxPayment, useUpdateTaxPayment } from "@fogarr/module-vehicles/client/use-taxes";
import type { TaxPaymentDetail } from "@fogarr/module-vehicles/contract";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, CheckboxField, TextField } from "@/ui";
import { RecordCost, useRecordCost } from "./cost";
import { AmountField, DateField, FormActions } from "./fields";
import { PendingFiles } from "./files";
import { useFormat, useVehiclesConfig } from "./shared";

/** El impuesto de un año (RF-VEH-25), pendiente o ya pagado. Solo el pagado tiene coste. */
export function TaxForm({ household, vehicle, tax, onSaved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; tax?: TaxPaymentDetail; onSaved(saved: TaxPaymentDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const { settings } = useVehiclesConfig(household.id);
  const create = useCreateTaxPayment();
  const update = useUpdateTaxPayment();
  const mutation = tax ? update : create;
  const form = useTaxForm({ today, tax, decimal });
  const { draft } = form;
  const cost = useRecordCost({ household, amountText: draft.amount, date: draft.paidOn, cost: tax?.cost, createByDefault: settings.createExpenseByDefault.taxPayment });
  const [receipts, setReceipts] = useState<readonly Attachment[]>([]);
  const [shown, setShown] = useState(false);
  const problem = form.problem ? t(`vehicles.taxes.error.${form.problem}`) : draft.isPaid ? cost.problem : null;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setShown(problem !== null);
    if (problem !== null) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    if (!tax) {
      create.mutate({ ...target, ...taxCreateInput(draft, cost.options), ...(receipts.length > 0 ? { receiptAttachmentIds: receipts.map((file) => file.id) } : {}) }, { onSuccess: onSaved });
      return;
    }
    const changes = taxUpdateInput(draft, tax, cost.options);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ ...target, taxPaymentId: tax.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="tax-form">
      <Card>
        <TextField label={t("vehicles.taxes.field.year")} value={draft.year} inputMode="numeric" maxLength={4} autoComplete="off" required onChange={(event) => form.set({ year: event.target.value })} />
        <DateField label={t("vehicles.taxes.field.dueDate")} hint={t("vehicles.taxes.field.dueDateHint")} value={draft.dueDate} onChange={(dueDate) => form.set({ dueDate })} />
        <TextField label={t("vehicles.taxes.field.municipality")} value={draft.municipality} maxLength={80} autoComplete="off" onChange={(event) => form.set({ municipality: event.target.value })} />
      </Card>
      <Card>
        {tax ? null : <CheckboxField label={t("vehicles.taxes.field.isPaid")} checked={draft.isPaid} onChange={(event) => form.set({ isPaid: event.target.checked })} />}
        <AmountField
          householdId={household.id}
          label={t(draft.isPaid ? "vehicles.payment.amount" : "vehicles.taxes.field.expected")}
          hint={tax?.isAmountEstimated ? t("vehicles.taxes.estimatedHint") : undefined}
          value={draft.amount}
          required={draft.isPaid}
          disabled={draft.isPaid && cost.field.locked !== null}
          onChange={(amount) => form.set({ amount })}
        />
        {draft.isPaid ? (
          <>
            <DateField label={t("vehicles.payment.paidOn")} value={draft.paidOn} max={today} required onChange={(paidOn) => form.set({ paidOn })} />
            <RecordCost cost={{ ...cost, dropsExpense: false }} />
          </>
        ) : null}
      </Card>
      <Card>
        <TextAreaField label={t("vehicles.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => form.set({ notes: event.target.value })} />
        {tax ? null : <PendingFiles household={household} label={t("vehicles.taxes.addReceipt")} camera files={receipts} onChange={setReceipts} />}
      </Card>
      <FormActions problem={shown ? problem : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
