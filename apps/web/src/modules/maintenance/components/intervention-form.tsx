import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useCreateIntervention, useUpdateIntervention } from "@fogarr/module-maintenance/client/use-interventions";
import type { InterventionDetail } from "@fogarr/module-maintenance/contract";
import { assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import type { Issue, Property } from "@fogarr/module-maintenance/domain/types";
import { ContactPicker, TextAreaField, useToday, documentsLostWith, ExpenseDocumentsNotice } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { CostSection, useCostSection } from "./cost-section";
import { AssetField, PerformerField, PropertyField } from "./fields";
import { PendingFiles } from "./files";
import { FormActions } from "./form-actions";
import { interventionCreateInput, interventionDraftError, interventionToDraft, interventionUpdateInput, MANUAL_KINDS, newInterventionDraft, type InterventionDraft, type InterventionDraftError } from "./intervention-draft";
import { MAX_MINUTES } from "./task-draft";

/** Un trabajo realizado: alta suelta (RF-MAN-39) y edición, con su coste (RF-MAN-41). */
export function InterventionForm({
  household,
  properties,
  intervention,
  issue,
  preset = {},
  onSaved,
  onCancel,
}: {
  household: HouseholdView;
  properties: readonly Property[];
  intervention?: InterventionDetail;
  /** Alta de una visita de esta incidencia (RF-MAN-36 b). */
  issue?: Issue | undefined;
  preset?: { propertyId?: string | undefined; assetId?: string | undefined };
  onSaved(saved: InterventionDetail | undefined): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const create = useCreateIntervention();
  const update = useUpdateIntervention();
  const [original] = useState<InterventionDraft>(() => {
    if (intervention) return interventionToDraft(intervention);
    const blank = newInterventionDraft(today, household.member.id, preset);
    return issue ? { ...blank, title: issue.title, assetId: issue.assetId ?? "", contactId: issue.contactId, performedByMemberId: issue.contactId ? null : blank.performedByMemberId } : blank;
  });
  const [savedCost] = useState(intervention?.cost ?? null);
  const [draft, setDraft] = useState(original);
  const [photos, setPhotos] = useState<readonly Attachment[]>([]);
  const [invoices, setInvoices] = useState<readonly Attachment[]>([]);
  const [deleteExpense, setDeleteExpense] = useState(true);
  const [problem, setProblem] = useState<InterventionDraftError | "cost" | null>(null);
  const cost = useCostSection(household, today, savedCost);
  const asset = useAsset(household.id, draft.assetId, { enabled: draft.assetId !== "" });
  const mutation = intervention ? update : create;
  const fromTask = intervention?.kind === "TASK_COMPLETION";
  const set = (patch: Partial<InterventionDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = interventionDraftError(draft, today) ?? (cost.invalid ? "cost" : null);
    setProblem(found);
    if (found) return;
    if (!intervention) {
      create.mutate(
        {
          householdId: household.id,
          ...interventionCreateInput(draft, cost.output, issue?.id),
          ...(photos.length > 0 ? { photoAttachmentIds: photos.map((file) => file.id) } : {}),
          ...(invoices.length > 0 ? { invoiceAttachmentIds: invoices.map((file) => file.id) } : {}),
        },
        { onSuccess: onSaved },
      );
      return;
    }
    // Sin permiso para ver importes el coste llega oculto: ni se cambia ni se quita.
    const changes = interventionUpdateInput(draft, original, { next: cost.output, saved: cost.offered ? savedCost : null, deleteExpense });
    if (Object.keys(changes).length === 0) onSaved(undefined);
    else update.mutate({ householdId: household.id, interventionId: intervention.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="intervention-form">
      <Card>
        <TextField label={t("maintenance.work.title")} value={draft.title} maxLength={120} required onChange={(event) => set({ title: event.target.value })} />
        {fromTask ? null : (
          <SelectField
            label={t("maintenance.work.kind")}
            value={draft.kind}
            options={MANUAL_KINDS.map((value) => ({ value, label: t(`maintenance.interventionKind.${value}`) }))}
            onChange={(event) => set({ kind: MANUAL_KINDS.find((value) => value === event.target.value) ?? "OTHER" })}
          />
        )}
        {intervention || issue ? null : (
          <>
            <PropertyField properties={properties} value={draft.propertyId} onChange={(propertyId) => set({ propertyId, assetId: "" })} />
            {can(household, "maintenance.asset.read") ? (
              <AssetField householdId={household.id} propertyId={draft.propertyId || undefined} value={draft.assetId} current={asset.data} emptyLabel={t("maintenance.form.wholeProperty")} onChange={(assetId) => set({ assetId })} />
            ) : null}
          </>
        )}
        <TextField
          label={t("maintenance.work.performedOn")}
          type="date"
          value={draft.performedOn}
          max={today}
          required
          onChange={(event) => {
            cost.follow(draft.performedOn, event.target.value);
            set({ performedOn: event.target.value });
          }}
        />
        <PerformerField householdId={household.id} value={draft.performedByMemberId} onChange={(performedByMemberId) => set({ performedByMemberId })} />
        {can(household, "core.contact.read") ? (
          <ContactPicker household={household} value={draft.contactId} onChange={(contactId) => set({ contactId })} kinds={asset.data ? assetCategory(asset.data.categoryKey).contactKinds : []} label={t("maintenance.work.contact")} />
        ) : null}
      </Card>
      <Card>
        <TextAreaField label={t("maintenance.common.notes")} value={draft.notes} maxLength={4_000} onChange={(event) => set({ notes: event.target.value })} />
        <TextField label={t("maintenance.work.duration")} type="number" inputMode="numeric" min={1} max={MAX_MINUTES} value={draft.minutes} onChange={(event) => set({ minutes: event.target.value })} />
        {intervention ? null : (
          <>
            <PendingFiles household={household} label={t("maintenance.files.addPhoto")} accept="image" files={photos} onChange={setPhotos} />
            <PendingFiles household={household} label={t("maintenance.files.addInvoice")} files={invoices} onChange={setInvoices} />
          </>
        )}
      </Card>
      {cost.offered ? (
        <Card>
          <CostSection cost={cost} label={t(savedCost ? "maintenance.work.hasCost" : "maintenance.work.addCost")} />
          {savedCost?.status === "LINKED" && !cost.on ? <CheckboxField label={t("maintenance.work.deleteExpense")} description={t("maintenance.work.deleteExpenseHint")} checked={deleteExpense} onChange={(event) => setDeleteExpense(event.target.checked)} /> : null}
        {savedCost?.status === "LINKED" && !cost.on && deleteExpense ? <ExpenseDocumentsNotice count={documentsLostWith(savedCost)} /> : null}
        </Card>
      ) : null}
      <FormActions problem={problem ? t(`maintenance.work.error.${problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
