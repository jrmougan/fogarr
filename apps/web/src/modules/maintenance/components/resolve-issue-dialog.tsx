import { useState } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import type { Issue, ResolveIssueInput } from "@fogarr/module-maintenance/domain/types";
import { ContactPicker, TextAreaField, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { CheckboxField, ConfirmDialog, TextField } from "@/ui";
import { CostSection, useCostSection } from "./cost-section";
import { PerformerField } from "./fields";
import { PendingFiles } from "./files";
import { ErrorNote } from "./shared";

/**
 * «Resolver» (F-03, RF-MAN-36): fecha y cómo se arregló y, salvo que se desmarque, el trabajo con
 * quién lo hizo, su factura, su foto y su coste. Nada de eso es obligatorio.
 */
export function ResolveIssueDialog({ household, issue, pending, error, onConfirm, onCancel }: { household: HouseholdView; issue: Issue; pending: boolean; error: unknown; onConfirm(input: ResolveIssueInput): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const asset = useAsset(household.id, issue.assetId ?? "", { enabled: issue.assetId !== null });
  const cost = useCostSection(household, today);
  const canRecord = can(household, "maintenance.intervention.create");
  const [resolvedOn, setResolvedOn] = useState<string>(today);
  const [resolution, setResolution] = useState("");
  // Con las visitas ya registradas, otro trabajo sería casi siempre una repetición.
  const [withWork, setWithWork] = useState(canRecord && issue.interventions.length === 0);
  // Con un contacto asociado, lo normal es que lo haya hecho él.
  const [performer, setPerformer] = useState<string | null>(issue.contactId ? null : household.member.id);
  const [contactId, setContactId] = useState(issue.contactId);
  const [photos, setPhotos] = useState<readonly Attachment[]>([]);
  const [invoices, setInvoices] = useState<readonly Attachment[]>([]);
  const invalid = !isPlainDate(resolvedOn) || resolvedOn > today || (withWork && cost.invalid);

  function confirm(): void {
    if (invalid) return;
    const notes = resolution.trim();
    onConfirm({
      resolvedOn,
      ...(notes ? { resolution: notes } : {}),
      ...(withWork
        ? {
            intervention: {
              performedOn: resolvedOn,
              performedByMemberId: performer,
              contactId,
              ...(notes ? { notes } : {}),
              ...(photos.length > 0 ? { photoAttachmentIds: photos.map((file) => file.id) } : {}),
              ...(invoices.length > 0 ? { invoiceAttachmentIds: invoices.map((file) => file.id) } : {}),
              ...(cost.output ? { cost: cost.output } : {}),
            },
          }
        : {}),
    });
  }

  return (
    <ConfirmDialog
      open
      title={t("maintenance.issues.resolveTitle", { title: issue.title })}
      confirmLabel={t("maintenance.issues.resolve")}
      cancelLabel={t("common.cancel")}
      pending={pending}
      confirmDisabled={invalid}
      onConfirm={confirm}
      onCancel={onCancel}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="resolve-issue">
        <TextField
          label={t("maintenance.issues.resolvedOn")}
          type="date"
          value={resolvedOn}
          max={today}
          required
          onChange={(event) => {
            cost.follow(resolvedOn, event.target.value);
            setResolvedOn(event.target.value);
          }}
        />
        <TextAreaField label={t("maintenance.issues.resolution")} value={resolution} maxLength={2_000} onChange={(event) => setResolution(event.target.value)} />
        {canRecord ? (
          <CheckboxField label={t("maintenance.issues.recordWork")} description={t("maintenance.issues.recordWorkHint")} checked={withWork} onChange={(event) => setWithWork(event.target.checked)} data-testid="resolve-with-work" />
        ) : null}
        {withWork ? (
          <>
            <PerformerField householdId={household.id} value={performer} onChange={setPerformer} />
            {can(household, "core.contact.read") ? (
              <ContactPicker household={household} value={contactId} onChange={setContactId} kinds={asset.data ? assetCategory(asset.data.categoryKey).contactKinds : []} label={t("maintenance.work.contact")} />
            ) : null}
            <PendingFiles household={household} label={t("maintenance.files.addInvoice")} files={invoices} onChange={setInvoices} />
            <PendingFiles household={household} label={t("maintenance.files.addPhoto")} accept="image" files={photos} onChange={setPhotos} />
            <CostSection cost={cost} />
          </>
        ) : null}
        <ErrorNote error={error} />
      </div>
    </ConfirmDialog>
  );
}
