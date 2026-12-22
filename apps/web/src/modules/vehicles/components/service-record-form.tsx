import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { serviceRecordCreateInput, serviceRecordUpdateInput, useServiceRecordForm, type ServiceRecordProblem } from "@fogarr/module-vehicles/client/use-service-record-form";
import { useCreateServiceRecord, useUpdateServiceRecord } from "@fogarr/module-vehicles/client/use-service-records";
import type { ServiceRecordDetail } from "@fogarr/module-vehicles/contract";
import { VEHICLE_SERVICE_KINDS, type ServicePlan, type VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { ContactPicker, TextAreaField, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { RecordCost, useRecordCost } from "./cost";
import { AmountField, DateField, FormActions, OdometerField, Section } from "./fields";
import { PendingFiles } from "./files";
import { useFormat, useVehiclesConfig } from "./shared";

const WORKSHOP_KINDS = ["workshop", "tyreShop", "dealer"] as const;

/**
 * Una intervención (RF-VEH-16) y los planes que cumple (RF-VEH-17). Con `planId`, la de «Hecho» de ese
 * plan (flujo C); con `issue`, la reparación de esa avería, que queda resuelta (RF-VEH-19).
 */
export function ServiceRecordForm({ household, vehicle, plans, planId, issue, record, onSaved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; plans: readonly ServicePlan[]; planId?: string | undefined; issue?: { id: string; title: string } | undefined; record?: ServiceRecordDetail; onSaved(saved: ServiceRecordDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const { settings } = useVehiclesConfig(household.id);
  const create = useCreateServiceRecord();
  const update = useUpdateServiceRecord();
  const mutation = record ? update : create;
  const form = useServiceRecordForm({ today, plans, planId, issue, record, decimal });
  const { draft } = form;
  const cost = useRecordCost({ household, amountText: draft.amount, date: draft.serviceDate, cost: record?.cost, createByDefault: settings.createExpenseByDefault.serviceRecord });
  const [invoices, setInvoices] = useState<readonly Attachment[]>([]);
  const [photos, setPhotos] = useState<readonly Attachment[]>([]);
  const [shown, setShown] = useState(false);
  const problem = form.problem ? t(`vehicles.records.error.${form.problem satisfies ServiceRecordProblem}`) : cost.problem;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setShown(problem !== null);
    if (problem !== null) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    if (!record) {
      const files = { ...(invoices.length > 0 ? { invoiceAttachmentIds: invoices.map((file) => file.id) } : {}), ...(photos.length > 0 ? { photoAttachmentIds: photos.map((file) => file.id) } : {}) };
      create.mutate({ ...target, ...serviceRecordCreateInput(draft, cost.options), ...(issue ? { issueId: issue.id } : {}), ...files }, { onSuccess: onSaved });
      return;
    }
    const changes = serviceRecordUpdateInput(draft, record, cost.options);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ ...target, serviceRecordId: record.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="service-record-form">
      {issue ? (
        <p role="note" className="rounded-card border border-primary p-3 text-sm" data-testid="service-record-issue">
          {t("vehicles.issues.repairNote", { title: issue.title })}
        </p>
      ) : null}
      {form.plans.length > 0 ? (
        <Card>
          <fieldset className="flex min-w-0 flex-col gap-2" data-testid="service-record-plans">
            <legend className="mb-2 text-sm font-medium">{t("vehicles.records.field.plans")}</legend>
            <p className="text-sm text-muted">{t("vehicles.records.field.plansHint")}</p>
            {form.plans.map((plan) => (
              <CheckboxField key={plan.id} label={plan.title} description={t(`vehicles.due.status.${plan.isActive && (plan.status === "OVERDUE" || plan.status === "DUE_SOON") ? plan.status : "OK"}`)} checked={draft.servicePlanIds.includes(plan.id)} onChange={(event) => form.togglePlan(plan.id, event.target.checked)} />
            ))}
          </fieldset>
        </Card>
      ) : null}
      <Card>
        <TextField label={t("vehicles.records.field.title")} value={draft.title} maxLength={120} required onChange={(event) => form.set({ title: event.target.value })} />
        <SelectField
          label={t("vehicles.records.field.kind")}
          value={draft.kind}
          options={VEHICLE_SERVICE_KINDS.map((value) => ({ value, label: t(`vehicles.serviceKind.${value}`) }))}
          onChange={(event) => form.set({ kind: VEHICLE_SERVICE_KINDS.find((value) => value === event.target.value) ?? "OTHER" })}
        />
        <DateField label={t("vehicles.records.field.date")} value={draft.serviceDate} max={today} required onChange={(serviceDate) => form.set({ serviceDate })} />
        {vehicle.tracksOdometer ? <OdometerField vehicle={vehicle} value={draft.odometer} onChange={(odometer) => form.set({ odometer })} /> : null}
        {vehicle.tracksOdometer && form.missesOdometer ? (
          <p className="text-sm" data-testid="service-record-needs-km">
            {t("vehicles.records.field.needsKm")}
          </p>
        ) : null}
        <CheckboxField label={t("vehicles.records.selfService")} checked={draft.isSelfService} onChange={(event) => form.set({ isSelfService: event.target.checked })} />
        {!draft.isSelfService && can(household, "core.contact.read") ? (
          <ContactPicker household={household} value={draft.workshopContactId} onChange={(workshopContactId) => form.set({ workshopContactId })} kinds={WORKSHOP_KINDS} label={t("vehicles.records.field.workshop")} />
        ) : null}
      </Card>
      <Card>
        <AmountField householdId={household.id} value={draft.amount} disabled={cost.field.locked !== null} onChange={(amount) => form.set({ amount })} />
        <RecordCost cost={cost} />
      </Card>
      <Card>
        <TextAreaField label={t("vehicles.records.field.description")} value={draft.description} maxLength={5_000} onChange={(event) => form.set({ description: event.target.value })} />
        {record ? null : (
          <>
            <PendingFiles household={household} label={t("vehicles.records.addInvoice")} camera files={invoices} onChange={setInvoices} />
            <PendingFiles household={household} label={t("vehicles.records.addPhoto")} accept="image" files={photos} onChange={setPhotos} />
          </>
        )}
      </Card>
      <Section title={t("vehicles.records.warranty")} open={draft.warrantyUntilDate !== "" || draft.warrantyUntilKm !== ""}>
        <DateField label={t("vehicles.records.field.warrantyUntilDate")} value={draft.warrantyUntilDate} min={draft.serviceDate} onChange={(warrantyUntilDate) => form.set({ warrantyUntilDate })} />
        {vehicle.tracksOdometer ? <OdometerField label={t("vehicles.records.field.warrantyUntilKm")} value={draft.warrantyUntilKm} onChange={(warrantyUntilKm) => form.set({ warrantyUntilKm })} /> : null}
      </Section>
      <FormActions problem={shown ? problem : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
