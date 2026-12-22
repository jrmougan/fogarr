import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import type { ContactKind } from "@fogarr/core/kernel";
import { serviceCreateInput, serviceUpdateInput, useServiceForm, type ServiceRecordDetail } from "@fogarr/module-pets/client/use-service-form";
import { useCreateServiceRecord, useUpdateServiceRecord } from "@fogarr/module-pets/client/use-services";
import { PET_SERVICE_KINDS } from "@fogarr/module-pets/domain/enums";
import type { InsurancePolicy } from "@fogarr/module-pets/domain/types";
import { ContactPicker, CostField, TextAreaField, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, SelectField, TextField } from "@/ui";
import { CostSection, useCostSection } from "./cost";
import { DateField, FormActions } from "./fields";
import { PendingFiles } from "./files";
import { useEnumLabel } from "./shared";

const CONTACT_KINDS: Readonly<Record<string, readonly ContactKind[]>> = { GROOMING: ["groomer"], BOARDING: ["petBoarding", "petSitter"], DAYCARE: ["petBoarding", "petSitter"], WALKING: ["petSitter"], TRAINING: ["petTrainer"], ACCESSORY: ["petShop"], INSURANCE_PREMIUM: ["insurer"], FEE: ["administrative"] };

export type ServiceOwner = { petId: string } | { policy: InsurancePolicy };

/** Peluquería, residencia, tasas… (RF-MAS-112) y, desde una póliza, el pago de su prima (RF-MAS-72). */
export function ServiceForm({ household, owner, record, onSaved, onCancel }: { household: HouseholdView; owner: ServiceOwner; record?: ServiceRecordDetail; onSaved(saved: ServiceRecordDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const policy = "policy" in owner ? owner.policy : null;
  const form = useServiceForm({ today, record, kind: policy ? "INSURANCE_PREMIUM" : "GROOMING", kindTitle: (kind) => (policy ? t("pets.insurance.paymentOf", { name: policy.insurerName }) : label("serviceKind", kind)) });
  const { draft } = form;
  // De quién es el pago lo decide el servidor: de su mascota si la póliza solo cubre a una; si no, compartido (RF-MAS-114).
  const paying = policy !== null && !record;
  // Reintentar tras un corte no apunta otro servicio ni otro gasto.
  const [clientId] = useState(createId);
  // El coste de una reserva lleva la fecha del pago, y solo si ya se ha pagado algo.
  const cost = useCostSection({ household, today, recordDate: form.isBooking ? today : draft.startDate, cost: record?.cost, startsOn: !record && !form.isBooking, proposedCents: policy?.premiumCents });
  const [receipts, setReceipts] = useState<readonly Attachment[]>([]);
  const create = useCreateServiceRecord();
  const update = useUpdateServiceRecord();
  const mutation = record ? update : create;
  const [tried, setTried] = useState(false);
  const problem = form.problem ? t(`pets.services.error.${form.problem}`) : cost.problem;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (problem) return;
    if (!record) {
      create.mutate({ householdId: household.id, ...serviceCreateInput(draft, { id: clientId, ...("policy" in owner ? { policyId: owner.policy.id } : owner) }, cost.output), ...(receipts.length > 0 ? { receiptAttachmentIds: receipts.map((file) => file.id) } : {}) }, { onSuccess: onSaved });
      return;
    }
    const changes = serviceUpdateInput(draft, record, cost.output);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ householdId: household.id, serviceRecordId: record.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="service-form">
      <Card title={t(record ? "pets.services.edit" : paying ? "pets.insurance.pay" : "pets.services.new")}>
        {paying ? <p className="text-sm text-muted">{t("pets.insurance.payHint")}</p> : null}
        {policy || record?.policyId ? null : <SelectField label={t("pets.services.kind")} value={draft.kind} options={PET_SERVICE_KINDS.map((value) => ({ value, label: label("serviceKind", value) }))} onChange={(event) => form.set({ kind: PET_SERVICE_KINDS.find((value) => value === event.target.value) ?? "OTHER" })} />}
        <TextField label={t("pets.services.name")} value={draft.title} maxLength={120} required autoComplete="off" onChange={(event) => form.set({ title: event.target.value })} />
        <DateField label={t(form.showsEnd ? "pets.services.startDate" : "pets.common.date")} value={draft.startDate} {...(form.canBook ? {} : { max: today })} required onChange={(startDate) => form.set({ startDate })} />
        {form.showsEnd ? <DateField label={t("pets.services.endDate")} value={draft.endDate} min={draft.startDate} onChange={(endDate) => form.set({ endDate })} /> : null}
        {!paying && can(household, "core.contact.read") ? <ContactPicker household={household} value={draft.contactId} onChange={(contactId) => form.set({ contactId })} kinds={CONTACT_KINDS[draft.kind] ?? []} label={t("pets.services.contact")} /> : null}
        <TextAreaField label={t("pets.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => form.set({ notes: event.target.value })} />
      </Card>
      <Card title={t("pets.services.costAndReceipt")}>
        {form.isBooking && cost.offered ? (
          <div className="flex flex-col gap-1 text-sm text-muted" data-testid="service-booking-hint">
            <p>{t("pets.services.bookingHint")}</p>
            <p>{t("pets.services.depositHint")}</p>
          </div>
        ) : null}
        {paying && cost.offered ? <CostField field={cost.field} /> : <CostSection cost={cost} {...(form.isBooking ? { label: t("pets.services.paid") } : {})} />}
        {record ? null : (
          <>
            <p className="text-sm text-muted">{t("pets.services.receiptHint")}</p>
            <PendingFiles household={household} label={t("pets.services.addReceipt")} camera files={receipts} onChange={setReceipts} />
          </>
        )}
      </Card>
      <FormActions problem={tried ? problem : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
