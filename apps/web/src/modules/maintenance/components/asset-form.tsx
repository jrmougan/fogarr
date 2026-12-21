import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { useMaintenanceSettings } from "@fogarr/module-maintenance/client/use-overview";
import { ASSET_CATEGORIES, assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import { MAX_SPECS, type CreateAssetInput, type Property } from "@fogarr/module-maintenance/domain/types";
import { ContactPicker, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, Icon, SelectField, TextField } from "@/ui";
import { assetCreateInput, assetDraftError, newSpec, warrantyOf, withName, type AssetDraft, type AssetDraftError } from "./asset-draft";
import { PropertyField, RoomField } from "./fields";
import { PendingFiles } from "./files";
import { FormActions } from "./form-actions";

/** Categorías con su texto traducido, por orden alfabético y «Otro» al final. */
export function useCategoryLabels(): Array<{ key: string; label: string }> {
  const t = useTranslations();
  const labels = ASSET_CATEGORIES.map(({ key }) => ({ key, label: t(`maintenance.assetCategory.${key}`) }));
  return labels.sort((a, b) => Number(a.key === "other") - Number(b.key === "other") || a.label.localeCompare(b.label));
}

function SpecsField({ draft, set }: { draft: AssetDraft; set(patch: Partial<AssetDraft>): void }) {
  const t = useTranslations();
  const { specs } = draft;
  const change = (key: string, patch: { label?: string; value?: string }) => set({ specs: specs.map((spec) => (spec.key === key ? { ...spec, ...patch } : spec)) });
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">{t("maintenance.assets.specs")}</legend>
      {specs.map((spec, index) => (
        <div key={spec.key} className="flex items-end gap-2">
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
            <TextField label={t("maintenance.assets.specLabel", { number: index + 1 })} value={spec.label} maxLength={60} onChange={(event) => change(spec.key, { label: event.target.value })} />
            <TextField label={t("maintenance.assets.specValue", { number: index + 1 })} value={spec.value} maxLength={200} onChange={(event) => change(spec.key, { value: event.target.value })} />
          </div>
          <Button variant="ghost" onClick={() => set({ specs: specs.filter((item) => item.key !== spec.key) })} aria-label={t("maintenance.assets.specRemove", { number: index + 1 })}>
            <Icon name="X" />
          </Button>
        </div>
      ))}
      {specs.length < MAX_SPECS ? (
        <Button variant="secondary" className="self-start" onClick={() => set({ specs: [...specs, newSpec()] })}>
          <Icon name="Plus" />
          {t("maintenance.assets.specAdd")}
        </Button>
      ) : null}
    </fieldset>
  );
}

/** Garantía legal propuesta con la fecha de compra: se puede corregir su fin o no guardarla (RF-MAN-13). */
function LegalWarrantyFields({ draft, set, months }: { draft: AssetDraft; set(patch: Partial<AssetDraft>): void; months: number }) {
  const t = useTranslations();
  const proposal = warrantyOf(draft, months);
  if (!proposal) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="legal-warranty">
      <CheckboxField label={t("maintenance.warranties.addLegal")} description={t("maintenance.warranties.legalHint", { months })} checked={draft.legalWarranty} onChange={(event) => set({ legalWarranty: event.target.checked })} />
      {draft.legalWarranty ? <TextField label={t("maintenance.warranties.end")} type="date" value={proposal.endDate} required onChange={(event) => set({ warrantyEnd: event.target.value, warrantyEndTouched: true })} /> : null}
    </div>
  );
}

export interface AssetFormSubmit {
  draft: AssetDraft;
  /** Entrada completa de un alta, con su garantía y sus ficheros. */
  create: CreateAssetInput;
}

/**
 * Formulario de un elemento: alta rápida (nombre, categoría y estancia; RF-MAN-05) y el resto
 * plegado en «Más detalles». Lo usan el alta, la edición y la sustitución.
 */
export function AssetForm({
  household,
  properties,
  initial,
  editing = false,
  pending,
  error,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  household: HouseholdView;
  properties: readonly Property[];
  initial: AssetDraft;
  editing?: boolean;
  pending: boolean;
  error: unknown;
  submitLabel?: string;
  onSubmit(value: AssetFormSubmit): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const labels = useCategoryLabels();
  const settings = useMaintenanceSettings(household.id);
  const [draft, setDraft] = useState(initial);
  const [photos, setPhotos] = useState<readonly Attachment[]>([]);
  const [invoices, setInvoices] = useState<readonly Attachment[]>([]);
  const [problem, setProblem] = useState<AssetDraftError | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(editing);
  const legalMonths = editing ? 0 : (settings.data?.legalWarrantyMonths ?? 0);
  // Sin permiso para ver importes, el precio llega oculto y escribirlo se rechaza.
  const withPrice = can(household, "maintenance.intervention.readCosts");
  const set = (patch: Partial<AssetDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (pending) return;
    const found = assetDraftError(draft, legalMonths);
    setProblem(found);
    if (found) {
      // El campo con el problema puede estar plegado.
      if (found !== "name") setDetailsOpen(true);
      return;
    }
    onSubmit({
      draft,
      create: {
        ...assetCreateInput(draft, { legalMonths, withPrice }),
        ...(photos.length > 0 ? { photoAttachmentIds: photos.map((file) => file.id) } : {}),
        ...(invoices.length > 0 ? { invoiceAttachmentIds: invoices.map((file) => file.id) } : {}),
      },
    });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="asset-form">
      <Card>
        <TextField label={t("maintenance.assets.name")} value={draft.name} maxLength={120} required onChange={(event) => setDraft((current) => withName(current, event.target.value, labels))} />
        <SelectField
          label={t("maintenance.assets.category")}
          value={draft.categoryKey}
          // Una categoría que esta web no conoce se conserva tal cual.
          options={[...labels.map(({ key, label }) => ({ value: key, label })), ...(labels.some((item) => item.key === draft.categoryKey) ? [] : [{ value: draft.categoryKey, label: draft.categoryKey }])]}
          onChange={(event) => set({ categoryKey: event.target.value, categoryTouched: true })}
        />
        <PropertyField properties={properties} value={draft.propertyId} onChange={(propertyId) => set({ propertyId, roomId: "" })} />
        {editing && draft.propertyId !== initial.propertyId ? <p className="text-sm text-muted">{t("maintenance.assets.moveHint")}</p> : null}
        <RoomField properties={properties} propertyId={draft.propertyId} value={draft.roomId} onChange={(roomId) => set({ roomId })} />
      </Card>
      <details className="rounded-card border border-border bg-surface px-4" open={detailsOpen} onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
        <summary className="flex min-h-11 cursor-pointer items-center font-medium" data-testid="asset-more">
          {t("maintenance.assets.moreDetails")}
        </summary>
        <div className="flex flex-col gap-3 pb-4">
          {editing ? null : (
            <>
              <PendingFiles household={household} label={t("maintenance.files.addPhoto")} accept="image" files={photos} onChange={setPhotos} />
              <PendingFiles household={household} label={t("maintenance.files.addInvoice")} files={invoices} onChange={setInvoices} />
            </>
          )}
          <TextField label={t("maintenance.assets.brand")} value={draft.brand} maxLength={80} onChange={(event) => set({ brand: event.target.value })} />
          <TextField label={t("maintenance.assets.model")} value={draft.model} maxLength={120} onChange={(event) => set({ model: event.target.value })} />
          <TextField label={t("maintenance.assets.serial")} value={draft.serialNumber} maxLength={120} autoComplete="off" onChange={(event) => set({ serialNumber: event.target.value })} />
          <TextField label={t("maintenance.assets.purchaseDate")} type="date" value={draft.purchaseDate} onChange={(event) => set({ purchaseDate: event.target.value })} />
          <LegalWarrantyFields draft={draft} set={set} months={legalMonths} />
          {withPrice ? <TextField label={t("maintenance.assets.price")} hint={t("maintenance.assets.priceHint")} inputMode="decimal" autoComplete="off" value={draft.priceText} onChange={(event) => set({ priceText: event.target.value })} /> : null}
          <TextField label={t("maintenance.assets.purchasedFrom")} value={draft.purchasedFrom} maxLength={120} onChange={(event) => set({ purchasedFrom: event.target.value })} />
          {can(household, "core.contact.read") ? (
            <ContactPicker household={household} value={draft.contactId} onChange={(contactId) => set({ contactId })} kinds={assetCategory(draft.categoryKey).contactKinds} label={t("maintenance.assets.service")} />
          ) : null}
          <TextField label={t("maintenance.assets.installedOn")} type="date" value={draft.installedOn} onChange={(event) => set({ installedOn: event.target.value })} />
          <TextField label={t("maintenance.assets.expectedLife")} type="number" inputMode="numeric" min={1} max={200} value={draft.expectedLife} onChange={(event) => set({ expectedLife: event.target.value })} />
          <TextField label={t("maintenance.assets.manualUrl")} type="url" value={draft.manualUrl} maxLength={2_000} placeholder="https://" onChange={(event) => set({ manualUrl: event.target.value })} />
          <SpecsField draft={draft} set={set} />
          <TextAreaField label={t("maintenance.common.notes")} value={draft.notes} maxLength={4_000} onChange={(event) => set({ notes: event.target.value })} />
        </div>
      </details>
      <FormActions problem={problem ? t(`maintenance.assets.error.${problem}`) : null} error={error} pending={pending} {...(submitLabel ? { label: submitLabel } : {})} onCancel={onCancel} />
    </form>
  );
}
