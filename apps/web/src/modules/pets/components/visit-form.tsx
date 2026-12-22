import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { useVisitForm, VISIT_PLAN_KINDS, visitCreateInput, visitUpdateInput, type VetVisitDetail, type VisitDraft, type VisitMode } from "@fogarr/module-pets/client/use-visit-form";
import { useCompleteVisit, useCreateVisit, useUpdateVisit } from "@fogarr/module-pets/client/use-visits";
import { PET_VISIT_REASONS, type CarePlan, type PetDetail } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField, TextField } from "@/ui";
import { CostSection, useCostSection } from "./cost";
import { DateField, FormActions, WeightField } from "./fields";
import { PendingFiles } from "./files";
import { PlanField, VetField } from "./record-fields";
import { useFormat } from "./shared";

/**
 * Programar, registrar hecha, dar por hecha y editar (RF-MAS-50 a 52). Una programada solo pide la cita;
 * una hecha, además, lo que pasó, su coste y sus papeles: solo la factura acompaña al gasto.
 */
export function VisitForm({ household, pet, plans, mode, visit, completing = false, initial, onSaved, onCancel }: { household: HouseholdView; pet: PetDetail; plans: readonly CarePlan[]; mode: VisitMode; visit?: VetVisitDetail; completing?: boolean; initial?: Partial<VisitDraft>; onSaved(saved: VetVisitDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { weightUnit: unit, decimal } = useFormat(household);
  const form = useVisitForm({ today, pet, plans, unit, decimal, mode, visit, completing, initial });
  const { draft } = form;
  const done = mode === "COMPLETED";
  const cost = useCostSection({ household, today, recordDate: draft.visitDate, cost: visit?.cost });
  const [invoices, setInvoices] = useState<readonly Attachment[]>([]);
  const [documents, setDocuments] = useState<readonly Attachment[]>([]);
  const create = useCreateVisit();
  const update = useUpdateVisit();
  const complete = useCompleteVisit();
  const mutation = completing ? complete : visit ? update : create;
  const [tried, setTried] = useState(false);
  const withFiles = done && (visit === undefined || completing);

  /** La lista COMPLETA: lo que ya tuviera la cita no se pierde al darla por hecha. */
  const files = () => ({
    ...(invoices.length > 0 ? { invoiceAttachmentIds: [...(visit?.invoiceAttachmentIds ?? []), ...invoices.map((file) => file.id)] } : {}),
    ...(documents.length > 0 ? { documentAttachmentIds: [...(visit?.documentAttachmentIds ?? []), ...documents.map((file) => file.id)] } : {}),
  });
  const problem = form.problem ? t(`pets.visits.error.${form.problem === "visitDate" ? (done ? "doneDate" : "plannedDate") : form.problem}`) : done ? cost.problem : null;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (problem) return;
    const target = { householdId: household.id };
    if (!visit) {
      create.mutate({ ...target, ...visitCreateInput(draft, mode, pet.id, unit, cost.output), ...files() }, { onSuccess: onSaved });
      return;
    }
    const changes = { ...visitUpdateInput(draft, visit, mode, unit, cost.output), ...files() };
    if (completing) complete.mutate({ ...target, visitId: visit.id, ...changes }, { onSuccess: onSaved });
    else if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ ...target, visitId: visit.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="visit-form" data-mode={mode}>
      <Card>
        <div className="grid gap-3 sm:grid-cols-2">
          <DateField label={t("pets.common.date")} value={draft.visitDate} required onChange={(visitDate) => form.set({ visitDate })} {...(done ? { max: today } : { min: today })} />
          <TextField label={t("pets.visits.time")} type="time" value={draft.startTime} onChange={(event) => form.set({ startTime: event.target.value })} {...(done ? {} : { hint: t("pets.visits.timeHint") })} />
        </div>
        <SelectField label={t("pets.visits.reason")} value={draft.reason} options={PET_VISIT_REASONS.map((value) => ({ value, label: t(`pets.visitReason.${value}`) }))} onChange={(event) => form.set({ reason: PET_VISIT_REASONS.find((value) => value === event.target.value) ?? "OTHER" })} />
        <TextField label={t("pets.visits.reasonText")} value={draft.reasonText} maxLength={300} autoComplete="off" onChange={(event) => form.set({ reasonText: event.target.value })} />
        <VetField household={household} value={draft.contactId} onChange={(contactId) => form.set({ contactId })} />
        <TextField label={t("pets.visits.vetName")} value={draft.vetName} maxLength={120} autoComplete="off" onChange={(event) => form.set({ vetName: event.target.value })} />
        {done ? null : <TextAreaField label={t("pets.common.notes")} value={draft.notes} maxLength={5_000} onChange={(event) => form.set({ notes: event.target.value })} />}
      </Card>
      {done ? (
        <>
          <Card title={t("pets.visits.outcome")}>
            <TextAreaField label={t("pets.visits.diagnosis")} value={draft.diagnosis} maxLength={5_000} onChange={(event) => form.set({ diagnosis: event.target.value })} />
            <WeightField label={t("pets.visits.weight")} unit={unit} value={draft.weight} onChange={(weight) => form.set({ weight })} />
            <DateField label={t("pets.visits.followUpDate")} hint={t("pets.visits.followUpHint")} value={draft.followUpDate} min={draft.visitDate} onChange={(followUpDate) => form.set({ followUpDate })} />
            <PlanField household={household} plans={plans} kinds={VISIT_PLAN_KINDS} value={draft.carePlanId} plan={form.plan} nextDueDate={form.nextDueDate} onChange={(carePlanId) => form.set({ carePlanId })} />
            <TextAreaField label={t("pets.common.notes")} value={draft.notes} maxLength={5_000} onChange={(event) => form.set({ notes: event.target.value })} />
          </Card>
          <Card title={t("pets.visits.costAndFiles")}>
            <CostSection cost={cost} />
            {withFiles ? (
              <>
                <h3 className="text-sm font-medium">{t("pets.visits.invoice")}</h3>
                <p className="text-sm text-muted">{t("pets.visits.invoiceHint")}</p>
                <PendingFiles household={household} label={t("pets.visits.addInvoice")} camera files={invoices} onChange={setInvoices} />
                <h3 className="text-sm font-medium">{t("pets.visits.documents")}</h3>
                <p className="text-sm text-muted">{t("pets.visits.documentsHint")}</p>
                <PendingFiles household={household} label={t("pets.visits.addDocument")} camera files={documents} onChange={setDocuments} />
              </>
            ) : null}
          </Card>
        </>
      ) : null}
      <FormActions problem={tried ? problem : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} {...(completing ? { label: t("pets.visits.markDone") } : {})} />
    </form>
  );
}
