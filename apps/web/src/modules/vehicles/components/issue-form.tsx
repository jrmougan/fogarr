import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { issueCreateInput, issueUpdateInput, useIssueForm } from "@fogarr/module-vehicles/client/use-issue-form";
import { useCreateIssue, useUpdateIssue } from "@fogarr/module-vehicles/client/use-issues";
import { VEHICLE_ISSUE_SEVERITIES, type Issue, type VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField, TextField } from "@/ui";
import { DateField, FormActions, OdometerField } from "./fields";
import { PendingFiles } from "./files";

export type SavedIssue = Issue & { warnings: readonly string[] };

/** Una avería (flujo E, RF-VEH-18): qué pasa, cómo de grave es y una foto. */
export function IssueForm({ household, vehicle, issue, onSaved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; issue?: Issue; onSaved(saved: SavedIssue): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const create = useCreateIssue();
  const update = useUpdateIssue();
  const mutation = issue ? update : create;
  const form = useIssueForm({ today, issue });
  const { draft } = form;
  const [photos, setPhotos] = useState<readonly Attachment[]>([]);
  const [shown, setShown] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setShown(form.problem !== null);
    if (form.problem !== null) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    if (!issue) {
      create.mutate({ ...target, ...issueCreateInput(form.id, draft), ...(photos.length > 0 ? { photoAttachmentIds: photos.map((file) => file.id) } : {}) }, { onSuccess: onSaved });
      return;
    }
    const changes = issueUpdateInput(draft, issue);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ ...target, issueId: issue.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="issue-form">
      <Card>
        <TextField label={t("vehicles.issues.field.title")} value={draft.title} maxLength={120} required onChange={(event) => form.set({ title: event.target.value })} />
        <SelectField
          label={t("vehicles.issues.field.severity")}
          value={draft.severity}
          options={VEHICLE_ISSUE_SEVERITIES.map((value) => ({ value, label: t(`vehicles.issueSeverity.${value}`) }))}
          onChange={(event) => form.set({ severity: VEHICLE_ISSUE_SEVERITIES.find((value) => value === event.target.value) ?? "MEDIUM" })}
        />
        {issue ? null : <PendingFiles household={household} label={t("vehicles.files.addPhoto")} accept="image" camera files={photos} onChange={setPhotos} />}
      </Card>
      <Card>
        <DateField label={t("vehicles.issues.field.occurredDate")} value={draft.occurredDate} max={today} required onChange={(occurredDate) => form.set({ occurredDate })} />
        {issue?.status === "RESOLVED" ? <DateField label={t("vehicles.issues.field.resolvedDate")} value={draft.resolvedDate} min={draft.occurredDate} max={today} required onChange={(resolvedDate) => form.set({ resolvedDate })} /> : null}
        {vehicle.tracksOdometer ? <OdometerField vehicle={vehicle} value={draft.odometer} onChange={(odometer) => form.set({ odometer })} /> : null}
        <TextAreaField label={t("vehicles.issues.field.description")} value={draft.description} maxLength={5_000} onChange={(event) => form.set({ description: event.target.value })} />
      </Card>
      {issue ? null : <p className="text-sm text-muted">{t("vehicles.issues.notifies")}</p>}
      <FormActions problem={shown && form.problem ? t(`vehicles.issues.error.${form.problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
