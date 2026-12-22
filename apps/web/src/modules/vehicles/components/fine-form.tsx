import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import type { Attachment } from "@fogarr/core/contract";
import { fineCreateInput, fineUpdateInput, useFineForm } from "@fogarr/module-vehicles/client/use-fine-form";
import { useCreateFine, useUpdateFine } from "@fogarr/module-vehicles/client/use-fines";
import type { FineDetail } from "@fogarr/module-vehicles/contract";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField, TextField } from "@/ui";
import { RecordCost, useRecordCost } from "./cost";
import { AmountField, DateField, FormActions } from "./fields";
import { PendingFiles } from "./files";
import { useFormat, useVehiclesConfig } from "./shared";

/** Una multa (flujo F, RF-VEH-27): propone el pronto pago. Se paga aparte; de una pagada se corrige el pago. */
export function FineForm({ household, vehicle, fine, onSaved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; fine?: FineDetail; onSaved(saved: FineDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const { settings } = useVehiclesConfig(household.id);
  const members = useMembers(household.id, { includeInactive: true }).data?.items ?? [];
  const create = useCreateFine();
  const update = useUpdateFine();
  const mutation = fine ? update : create;
  const form = useFineForm({ today, profile: settings.countryProfile, fine, decimal });
  const { draft } = form;
  const isPaid = fine?.status === "PAID";
  const cost = useRecordCost({ household, amountText: draft.paidAmount, date: draft.paidOn, cost: fine?.cost, createByDefault: settings.createExpenseByDefault.fine });
  const [notices, setNotices] = useState<readonly Attachment[]>([]);
  const [shown, setShown] = useState(false);
  const problem = form.problem ? t(`vehicles.fines.error.${form.problem}`) : isPaid ? cost.problem : null;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setShown(problem !== null);
    if (problem !== null) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    if (!fine) {
      create.mutate({ ...target, ...fineCreateInput(draft), ...(notices.length > 0 ? { documentAttachmentIds: notices.map((file) => file.id) } : {}) }, { onSuccess: onSaved });
      return;
    }
    const changes = fineUpdateInput(draft, fine, cost.options);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ ...target, fineId: fine.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="fine-form">
      <Card>
        <TextField label={t("vehicles.fines.field.description")} value={draft.description} maxLength={200} required autoComplete="off" onChange={(event) => form.set({ description: event.target.value })} />
        <DateField label={t("vehicles.fines.field.offenseDate")} value={draft.offenseDate} max={today} required onChange={(offenseDate) => form.set({ offenseDate })} />
        <AmountField householdId={household.id} label={t("vehicles.fines.field.fullAmount")} value={draft.fullAmount} required onChange={(fullAmount) => form.set({ fullAmount })} />
        <SelectField
          label={t("vehicles.fines.field.driver")}
          hint={t("vehicles.fines.field.driverHint")}
          value={draft.driverMemberId ?? ""}
          options={[{ value: "", label: t("vehicles.common.optional") }, ...members.filter((member) => member.status === "ACTIVE" || member.id === draft.driverMemberId).map((member) => ({ value: member.id, label: member.displayName }))]}
          onChange={(event) => form.set({ driverMemberId: event.target.value || null })}
        />
      </Card>
      <Card>
        <DateField label={t("vehicles.fines.field.notifiedOn")} hint={t("vehicles.fines.field.notifiedHint")} value={draft.notifiedOn} min={draft.offenseDate} max={today} onChange={(notifiedOn) => form.set({ notifiedOn })} />
        <AmountField householdId={household.id} label={t("vehicles.fines.field.reducedAmount")} value={draft.reducedAmount} onChange={(reducedAmount) => form.set({ reducedAmount })} />
        <DateField label={t("vehicles.fines.field.reducedUntilDate")} value={draft.reducedUntilDate} min={draft.notifiedOn || draft.offenseDate} onChange={(reducedUntilDate) => form.set({ reducedUntilDate })} />
        <output className="text-sm text-muted" data-testid="fine-proposed">
          {form.isProposed ? t("vehicles.fines.field.reducedHint") : null}
        </output>
      </Card>
      {isPaid ? (
        <Card>
          <DateField label={t("vehicles.payment.paidOn")} value={draft.paidOn} min={draft.offenseDate} max={today} required onChange={(paidOn) => form.set({ paidOn })} />
          <AmountField householdId={household.id} label={t("vehicles.payment.amount")} value={draft.paidAmount} required disabled={cost.field.locked !== null} onChange={(paidAmount) => form.set({ paidAmount })} />
          <RecordCost cost={{ ...cost, dropsExpense: false }} />
        </Card>
      ) : null}
      <Card title={t("vehicles.fines.more")}>
        <TextField label={t("vehicles.fines.field.authority")} value={draft.authority} maxLength={80} autoComplete="off" onChange={(event) => form.set({ authority: event.target.value })} />
        <TextField label={t("vehicles.fines.field.referenceNumber")} value={draft.referenceNumber} maxLength={60} autoComplete="off" onChange={(event) => form.set({ referenceNumber: event.target.value })} />
        <TextField label={t("vehicles.fines.field.location")} value={draft.location} maxLength={120} autoComplete="off" onChange={(event) => form.set({ location: event.target.value })} />
        <TextField label={t("vehicles.fines.field.points")} value={draft.points} inputMode="numeric" maxLength={2} autoComplete="off" onChange={(event) => form.set({ points: event.target.value })} />
        <TextAreaField label={t("vehicles.common.notes")} value={draft.notes} maxLength={5_000} onChange={(event) => form.set({ notes: event.target.value })} />
        {fine ? null : <PendingFiles household={household} label={t("vehicles.fines.addNotice")} camera files={notices} onChange={setNotices} />}
      </Card>
      <FormActions problem={shown ? problem : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
