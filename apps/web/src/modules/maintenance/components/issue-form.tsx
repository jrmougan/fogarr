import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import type { Attachment } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useCreateIssue, useUpdateIssue } from "@fogarr/module-maintenance/client/use-issues";
import { assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import { MAINTENANCE_ISSUE_SEVERITIES, type Asset, type Issue, type Property } from "@fogarr/module-maintenance/domain/types";
import { ContactPicker, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { AssetField, PropertyField, RoomField } from "./fields";
import { PendingFiles } from "./files";
import { FormActions } from "./form-actions";
import { issueCreateInput, issueDraftError, issueToDraft, issueUpdateInput, newIssueDraft, type AppointmentDraft, type IssueDraft, type IssueDraftError } from "./issue-draft";
import { ContactLine, useFormat } from "./shared";

/** Día y hora de la visita, en la zona del hogar. */
export function AppointmentFields({ value, onChange }: { value: AppointmentDraft; onChange(value: AppointmentDraft): void }) {
  const t = useTranslations();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField label={t("maintenance.issues.appointmentDate")} type="date" value={value.date} onChange={(event) => onChange({ ...value, date: event.target.value })} />
      <TextField label={t("maintenance.issues.appointmentTime")} type="time" value={value.time} onChange={(event) => onChange({ ...value, time: event.target.value })} />
    </div>
  );
}

const underWarranty = (asset: Asset | undefined): boolean => asset?.warranty.status === "ACTIVE" || asset?.warranty.status === "EXPIRING";

/** El elemento está en garantía: se avisa antes de llamar a nadie y se dice a quién reclamar (RF-MAN-16). */
function WarrantyNote({ household, asset }: { household: HouseholdView; asset: Asset }) {
  const t = useTranslations();
  const { date } = useFormat();
  const current = asset.warranties.find((warranty) => (warranty.status === "ACTIVE" || warranty.status === "EXPIRING") && warranty.contact);
  const contact = current?.contact ?? asset.contact;
  return (
    <div role="note" className="flex flex-col gap-1 rounded-card border border-primary p-3 text-sm" data-testid="issue-warranty">
      <p>{asset.warranty.endDate ? t("maintenance.issues.warrantyUntil", { asset: asset.name, date: date(asset.warranty.endDate) }) : t("maintenance.issues.underWarranty")}</p>
      {contact ? <ContactLine household={household} contact={contact} /> : null}
    </div>
  );
}

/**
 * Alta y edición de una incidencia (F-03): foto, título y gravedad a la vista; el resto, plegado.
 * El `id` se genera una vez al abrir el formulario: guardar dos veces no la duplica.
 */
export function IssueForm({
  household,
  properties,
  issue,
  preset = {},
  onSaved,
  onCancel,
}: {
  household: HouseholdView;
  properties: readonly Property[];
  issue?: Issue;
  preset?: { propertyId?: string | undefined; assetId?: string | undefined };
  onSaved(issueId: string): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const { decimal } = useFormat();
  const create = useCreateIssue();
  const update = useUpdateIssue();
  const [clientId] = useState(createId);
  const [original] = useState<IssueDraft>(() => (issue ? issueToDraft(issue, { timeZone: household.timezone, decimal }) : newIssueDraft(preset)));
  const [draft, setDraft] = useState(original);
  // Mientras nadie toque la casilla, la decide la garantía del elemento.
  const [warrantyTouched, setWarrantyTouched] = useState(issue !== undefined);
  const [photos, setPhotos] = useState<readonly Attachment[]>([]);
  const [problem, setProblem] = useState<IssueDraftError | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(issue !== undefined);
  const manage = can(household, "maintenance.issue.update");
  const options = { timeZone: household.timezone, manage, withCosts: can(household, "maintenance.intervention.readCosts") };
  const asset = useAsset(household.id, draft.assetId, { enabled: draft.assetId !== "" });
  const members = useMembers(household.id, { includeInactive: true });
  const covered = draft.assetId !== "" && underWarranty(asset.data);
  const effective: IssueDraft = warrantyTouched ? draft : { ...draft, isUnderWarranty: covered };
  const mutation = issue ? update : create;
  const set = (patch: Partial<IssueDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = issueDraftError(effective);
    setProblem(found);
    if (found) {
      // El campo con el problema puede estar plegado.
      if (found !== "title") setDetailsOpen(true);
      return;
    }
    if (!issue) {
      create.mutate(
        { householdId: household.id, ...issueCreateInput(clientId, effective, options), ...(photos.length > 0 ? { photoAttachmentIds: photos.map((file) => file.id) } : {}) },
        { onSuccess: (saved) => onSaved(saved.id) },
      );
      return;
    }
    const changes = issueUpdateInput(effective, original, options);
    if (Object.keys(changes).length === 0) onSaved(issue.id);
    else update.mutate({ householdId: household.id, issueId: issue.id, ...changes }, { onSuccess: (saved) => onSaved(saved.id) });
  }

  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || member.id === original.assignedToMemberId);
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="issue-form">
      <Card>
        {issue ? null : <PendingFiles household={household} label={t("maintenance.files.addPhoto")} accept="image" camera files={photos} onChange={setPhotos} />}
        <TextField label={t("maintenance.issues.title")} value={draft.title} maxLength={120} required onChange={(event) => set({ title: event.target.value })} />
        <SelectField
          label={t("maintenance.issues.severity")}
          value={draft.severity}
          {...(draft.severity === "URGENT" && !issue ? { hint: t("maintenance.issues.urgentHint") } : {})}
          options={MAINTENANCE_ISSUE_SEVERITIES.map((value) => ({ value, label: t(`maintenance.issueSeverity.${value}`) }))}
          onChange={(event) => set({ severity: MAINTENANCE_ISSUE_SEVERITIES.find((value) => value === event.target.value) ?? "NORMAL" })}
        />
        {covered && asset.data ? <WarrantyNote household={household} asset={asset.data} /> : null}
      </Card>
      <details className="rounded-card border border-border bg-surface px-4" open={detailsOpen} onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
        <summary className="flex min-h-11 cursor-pointer items-center font-medium" data-testid="issue-more">
          {t("maintenance.assets.moreDetails")}
        </summary>
        <div className="flex flex-col gap-3 pb-4">
          <TextAreaField label={t("maintenance.issues.description")} value={draft.description} maxLength={4_000} onChange={(event) => set({ description: event.target.value })} />
          <PropertyField properties={properties} value={draft.propertyId} onChange={(propertyId) => set({ propertyId, assetId: "", roomId: "" })} />
          {can(household, "maintenance.asset.read") ? (
            <AssetField householdId={household.id} propertyId={draft.propertyId || undefined} value={draft.assetId} current={asset.data} onChange={(assetId) => set({ assetId, roomId: "" })} />
          ) : null}
          {draft.assetId ? null : <RoomField properties={properties} propertyId={draft.propertyId} value={draft.roomId} onChange={(roomId) => set({ roomId })} />}
          {draft.assetId ? (
            <CheckboxField
              label={t("maintenance.issues.underWarranty")}
              checked={effective.isUnderWarranty}
              onChange={(event) => {
                setWarrantyTouched(true);
                set({ isUnderWarranty: event.target.checked });
              }}
            />
          ) : null}
          {manage ? (
            <>
              <SelectField
                label={t("maintenance.issues.assignedTo")}
                value={draft.assignedToMemberId}
                options={[{ value: "", label: t("maintenance.issues.nobody") }, ...people.map((member) => ({ value: member.id, label: member.displayName }))]}
                onChange={(event) => set({ assignedToMemberId: event.target.value })}
              />
              {can(household, "core.contact.read") ? (
                <ContactPicker household={household} value={draft.contactId} onChange={(contactId) => set({ contactId })} kinds={asset.data ? assetCategory(asset.data.categoryKey).contactKinds : []} label={t("maintenance.work.contact")} />
              ) : null}
              <AppointmentFields value={draft.appointment} onChange={(appointment) => set({ appointment })} />
              {options.withCosts ? (
                <TextField label={t("maintenance.issues.estimate")} hint={t("maintenance.issues.estimateHint")} inputMode="decimal" autoComplete="off" value={draft.estimateText} onChange={(event) => set({ estimateText: event.target.value })} />
              ) : null}
            </>
          ) : null}
        </div>
      </details>
      <FormActions problem={problem ? t(`maintenance.issues.error.${problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
