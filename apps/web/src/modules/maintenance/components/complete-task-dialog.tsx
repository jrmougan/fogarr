import { useState } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useTask } from "@fogarr/module-maintenance/client/use-tasks";
import { assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import type { CompleteTaskInput, TaskSummary } from "@fogarr/module-maintenance/domain/types";
import { ContactPicker, TextAreaField, toggled } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { CheckboxField, ConfirmDialog, TextField } from "@/ui";
import { CostSection, useCostSection } from "./cost-section";
import { PerformerField } from "./fields";
import { PendingFiles } from "./files";
import { ErrorNote } from "./shared";
import { AddSuppliesButton } from "./supplies";
import { MAX_MINUTES, wholeNumber } from "./task-draft";

/**
 * Hoja de completar una tarea con detalles (RF-MAN-20, F-02): fecha, quién, pasos, notas,
 * ficheros y coste. Los pasos sin marcar no impiden completar (RF-MAN-22 b).
 */
export function CompleteTaskDialog({
  household,
  task,
  today,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  household: HouseholdView;
  task: TaskSummary;
  today: PlainDate;
  pending: boolean;
  error: unknown;
  onConfirm(input: CompleteTaskInput): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const detail = useTask(household.id, task.id);
  const asset = useAsset(household.id, task.assetId ?? "", { enabled: task.assetId !== null });
  const cost = useCostSection(household, today);
  const [performedOn, setPerformedOn] = useState<string>(today);
  // Una tarea que pide un profesional no la ha hecho, normalmente, quien la marca.
  const [performer, setPerformer] = useState<string | null>(task.requiresProfessional ? null : household.member.id);
  // `undefined`: sin tocar, se propone el contacto de la tarea.
  const [chosenContact, setChosenContact] = useState<string | null | undefined>(undefined);
  const contactId = chosenContact === undefined ? (detail.data?.contactId ?? null) : chosenContact;
  const [steps, setSteps] = useState<readonly string[]>([]);
  const [notes, setNotes] = useState("");
  const [minutes, setMinutes] = useState("");
  const [photos, setPhotos] = useState<readonly Attachment[]>([]);
  const [invoices, setInvoices] = useState<readonly Attachment[]>([]);

  const minutesValid = minutes.trim() === "" || wholeNumber(minutes, 1, MAX_MINUTES) !== null;
  const invalid = !isPlainDate(performedOn) || performedOn > today || !minutesValid || cost.invalid;

  function confirm(): void {
    if (invalid) return;
    onConfirm({
      occurrenceSeq: task.occurrenceSeq,
      performedOn,
      performedByMemberId: performer,
      ...(contactId ? { contactId } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(steps.length > 0 ? { checklistDone: [...steps] } : {}),
      ...(minutes.trim() ? { durationMinutes: Number(minutes) } : {}),
      ...(photos.length > 0 ? { photoAttachmentIds: photos.map((file) => file.id) } : {}),
      ...(invoices.length > 0 ? { invoiceAttachmentIds: invoices.map((file) => file.id) } : {}),
      ...(cost.output ? { cost: cost.output } : {}),
    });
  }

  return (
    <ConfirmDialog
      open
      title={t("maintenance.complete.title", { title: task.title })}
      confirmLabel={t("maintenance.complete.confirm")}
      cancelLabel={t("common.cancel")}
      pending={pending}
      // Con los pasos por cargar, confirmar los daría por no hechos.
      confirmDisabled={invalid || (task.hasChecklist && detail.isPending)}
      onConfirm={confirm}
      onCancel={onCancel}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="complete-task">
        {task.hasChecklist && detail.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {detail.data && detail.data.checklist.length > 0 ? (
          <fieldset className="flex flex-col gap-2" data-testid="complete-steps">
            <legend className="mb-2 text-sm font-medium">{t("maintenance.tasks.steps")}</legend>
            {detail.data.checklist.map((step) => (
              <CheckboxField key={step.id} label={step.text} checked={steps.includes(step.id)} onChange={(event) => setSteps(toggled(steps, step.id, event.target.checked))} />
            ))}
          </fieldset>
        ) : null}
        <TextField
          label={t("maintenance.work.performedOn")}
          type="date"
          value={performedOn}
          max={today}
          required
          onChange={(event) => {
            cost.follow(performedOn, event.target.value);
            setPerformedOn(event.target.value);
          }}
        />
        <PerformerField householdId={household.id} value={performer} onChange={setPerformer} />
        {can(household, "core.contact.read") ? (
          <ContactPicker household={household} value={contactId} onChange={setChosenContact} kinds={asset.data ? assetCategory(asset.data.categoryKey).contactKinds : []} label={t("maintenance.work.contact")} />
        ) : null}
        <TextAreaField label={t("maintenance.common.notes")} value={notes} maxLength={4_000} onChange={(event) => setNotes(event.target.value)} />
        <TextField
          label={t("maintenance.work.duration")}
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_MINUTES}
          value={minutes}
          onChange={(event) => setMinutes(event.target.value)}
          {...(minutesValid ? {} : { hint: t("maintenance.form.error.minutes"), "aria-invalid": true as const })}
        />
        <PendingFiles household={household} label={t("maintenance.files.addPhoto")} accept="image" files={photos} onChange={setPhotos} />
        <PendingFiles household={household} label={t("maintenance.files.addInvoice")} files={invoices} onChange={setInvoices} />
        <CostSection cost={cost} />
        {detail.data ? <AddSuppliesButton household={household} task={detail.data} /> : null}
        <ErrorNote error={error} />
      </div>
    </ConfirmDialog>
  );
}
