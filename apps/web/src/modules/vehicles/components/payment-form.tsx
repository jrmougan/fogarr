import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { paymentInput, usePaymentForm, type PaymentInput } from "@fogarr/module-vehicles/client/use-payment-form";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { RecordCost, useRecordCost } from "./cost";
import { AmountField, DateField, FormActions } from "./fields";
import { PendingFiles } from "./files";
import { useFormat } from "./shared";

/** «Marcar como pagado» un impuesto o una multa: fecha, importe propuesto y su coste. */
export function PaymentForm({
  household,
  title,
  submitLabel,
  since,
  propose,
  proposedHint,
  createByDefault,
  receiptLabel,
  pending,
  error,
  onPay,
  onCancel,
}: {
  household: HouseholdView;
  title: string;
  submitLabel: string;
  /** Antes de ese día no se pudo pagar. */
  since?: string;
  /** El importe que se propone para ese día. */
  propose(day: string): number | null;
  /** De dónde sale el importe, mientras se ve el propuesto. */
  proposedHint?(day: string): string | undefined;
  /** «Añadir a Gastos» marcada de entrada. */
  createByDefault: boolean;
  /** Con él, se puede adjuntar el justificante. */
  receiptLabel?: string;
  pending: boolean;
  error: unknown;
  onPay(input: PaymentInput, receiptIds: string[]): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const form = usePaymentForm({ today, since, propose, decimal });
  const { draft } = form;
  const cost = useRecordCost({ household, amountText: draft.amount, date: draft.paidOn, createByDefault });
  const [receipts, setReceipts] = useState<readonly Attachment[]>([]);
  const [shown, setShown] = useState(false);
  const problem = form.problem ? t(since && form.problem === "paidOn" ? "vehicles.fines.error.paidOn" : `vehicles.payment.error.${form.problem}`) : cost.problem;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (pending) return;
    setShown(problem !== null);
    const input = paymentInput(draft, cost.options);
    if (problem === null && input) onPay(input, receipts.map((file) => file.id));
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="payment-form">
      <Card title={title}>
        <DateField label={t("vehicles.payment.paidOn")} value={draft.paidOn} {...(since ? { min: since } : {})} max={today} required onChange={(paidOn) => form.set({ paidOn })} />
        <AmountField householdId={household.id} label={t("vehicles.payment.amount")} hint={form.isProposed ? proposedHint?.(draft.paidOn) : undefined} value={draft.amount} required onChange={(amount) => form.set({ amount })} />
        <RecordCost cost={cost} />
        {receiptLabel ? <PendingFiles household={household} label={receiptLabel} camera files={receipts} onChange={setReceipts} /> : null}
      </Card>
      <FormActions problem={shown ? problem : null} error={error} pending={pending} label={submitLabel} onCancel={onCancel} />
    </form>
  );
}
