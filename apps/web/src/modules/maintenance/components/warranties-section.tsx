import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useCreateWarranty, useRemoveWarranty, useUpdateWarranty } from "@fogarr/module-maintenance/client/use-assets";
import { useMaintenanceSettings } from "@fogarr/module-maintenance/client/use-overview";
import { MAINTENANCE_WARRANTY_KINDS, type Asset, type MaintenanceWarrantyKind, type Warranty } from "@fogarr/module-maintenance/domain/types";
import { proposeLegalWarranty } from "@fogarr/module-maintenance/domain/warranty";
import { ContactPicker, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, SelectField, TextField } from "@/ui";
import { LinkedFiles, PendingFiles } from "./files";
import { FormActions } from "./form-actions";
import { ContactLine, ErrorNote, mayDo, useFormat } from "./shared";
import { changedFields } from "./task-draft";
import { useEnumLabel } from "./task-text";
import { WarrantyBadge } from "./warranty-badge";

interface WarrantyDraft {
  kind: MaintenanceWarrantyKind;
  startDate: string;
  endDate: string;
  contactId: string | null;
  reference: string;
  coverage: string;
}

const toInput = (draft: WarrantyDraft) => ({
  kind: draft.kind,
  startDate: draft.startDate,
  endDate: draft.endDate,
  contactId: draft.contactId,
  reference: draft.reference.trim() || null,
  coverage: draft.coverage.trim() || null,
});

function WarrantyForm({ household, asset, warranty, legalMonths, onDone }: { household: HouseholdView; asset: Asset; warranty?: Warranty; legalMonths: number; onDone(): void }) {
  const t = useTranslations();
  const create = useCreateWarranty();
  const update = useUpdateWarranty();
  const [original] = useState<WarrantyDraft>(() => {
    if (warranty) {
      const { startDate, endDate, contactId } = warranty;
      return { kind: MAINTENANCE_WARRANTY_KINDS.find((kind) => kind === warranty.kind) ?? "LEGAL", startDate, endDate, contactId, reference: warranty.reference ?? "", coverage: warranty.coverage ?? "" };
    }
    // La primera, con fecha de compra, ya propuesta (RF-MAN-13 b).
    const proposal = asset.warranties.length === 0 && asset.purchaseDate && isPlainDate(asset.purchaseDate) ? proposeLegalWarranty(asset.purchaseDate, legalMonths) : null;
    return { kind: proposal ? "LEGAL" : "MANUFACTURER", startDate: proposal?.startDate ?? asset.purchaseDate ?? "", endDate: proposal?.endDate ?? "", contactId: null, reference: "", coverage: "" };
  });
  const [draft, setDraft] = useState(original);
  const [files, setFiles] = useState<readonly Attachment[]>([]);
  const [problem, setProblem] = useState<"dates" | "order" | null>(null);
  const mutation = warranty ? update : create;
  const set = (patch: Partial<WarrantyDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = !isPlainDate(draft.startDate) || !isPlainDate(draft.endDate) ? "dates" : draft.endDate < draft.startDate ? "order" : null;
    setProblem(found);
    if (found) return;
    if (!warranty) {
      create.mutate({ householdId: household.id, assetId: asset.id, ...toInput(draft), ...(files.length > 0 ? { attachmentIds: files.map((file) => file.id) } : {}) }, { onSuccess: onDone });
      return;
    }
    const changes = changedFields(toInput(draft), toInput(original));
    if (Object.keys(changes).length === 0) onDone();
    else update.mutate({ householdId: household.id, warrantyId: warranty.id, ...changes }, { onSuccess: onDone });
  }

  return (
    <Card>
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="warranty-form">
        <SelectField
          label={t("maintenance.warranties.kind")}
          value={draft.kind}
          options={MAINTENANCE_WARRANTY_KINDS.map((value) => ({ value, label: t(`maintenance.warrantyKind.${value}`) }))}
          onChange={(event) => set({ kind: MAINTENANCE_WARRANTY_KINDS.find((value) => value === event.target.value) ?? "LEGAL" })}
        />
        <TextField label={t("maintenance.warranties.start")} type="date" value={draft.startDate} required onChange={(event) => set({ startDate: event.target.value })} />
        <TextField label={t("maintenance.warranties.end")} type="date" value={draft.endDate} required onChange={(event) => set({ endDate: event.target.value })} />
        {can(household, "core.contact.read") ? <ContactPicker household={household} value={draft.contactId} onChange={(contactId) => set({ contactId })} kinds={["shop", "applianceService"]} label={t("maintenance.warranties.contact")} /> : null}
        <TextField label={t("maintenance.warranties.reference")} value={draft.reference} maxLength={80} onChange={(event) => set({ reference: event.target.value })} />
        <TextAreaField label={t("maintenance.warranties.coverage")} value={draft.coverage} maxLength={1_000} onChange={(event) => set({ coverage: event.target.value })} />
        {warranty ? null : <PendingFiles household={household} label={t("maintenance.files.addDocument")} files={files} onChange={setFiles} />}
        <FormActions problem={problem ? t(`maintenance.warranties.error.${problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onDone} />
      </form>
    </Card>
  );
}

/** Garantías de un elemento, con su certificado y su aviso de vencimiento (RF-MAN-13 a 15). */
export function WarrantiesSection({ household, asset }: { household: HouseholdView; asset: Asset }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date } = useFormat();
  const settings = useMaintenanceSettings(household.id);
  const remove = useRemoveWarranty();
  const update = useUpdateWarranty();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Warranty | null>(null);
  const writable = mayDo(household, "maintenance.asset.update");
  const legalMonths = settings.data?.legalWarrantyMonths ?? 0;
  return (
    <section className="flex flex-col gap-2" data-testid="warranties">
      <h2 className="text-base font-semibold">{t("maintenance.warranties.title")}</h2>
      {asset.warranties.length === 0 ? <p className="text-sm text-muted">{t("maintenance.warranties.empty")}</p> : null}
      {asset.warranties.map((warranty) =>
        editing === warranty.id ? (
          <WarrantyForm key={warranty.id} household={household} asset={asset} warranty={warranty} legalMonths={legalMonths} onDone={() => setEditing(null)} />
        ) : (
          <Card key={warranty.id}>
            <div className="flex flex-col gap-1 text-sm" data-testid="warranty-item">
              <p className="flex flex-wrap items-center gap-2 text-base font-medium">
                {label("warrantyKind", warranty.kind, MAINTENANCE_WARRANTY_KINDS)}
                <WarrantyBadge warranty={warranty} />
              </p>
              <p className="text-muted">{t("maintenance.warranties.range", { start: date(warranty.startDate), end: date(warranty.endDate) })}</p>
              {warranty.contact ? <ContactLine householdId={household.id} contact={warranty.contact} /> : null}
              {warranty.reference ? <p>{t("maintenance.warranties.referenceOf", { reference: warranty.reference })}</p> : null}
              {warranty.coverage ? <p className="break-words whitespace-pre-line">{warranty.coverage}</p> : null}
            </div>
            <LinkedFiles
              household={household}
              entity={{ refModule: "maintenance", refType: "warranty", refId: warranty.id }}
              fileRole="document"
              label={t("maintenance.files.addDocument")}
              writable={writable}
              onAdd={(attachmentIds) => update.mutateAsync({ householdId: household.id, warrantyId: warranty.id, attachmentIds })}
            />
            {writable ? (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setEditing(warranty.id)}>
                  {t("maintenance.common.edit")}
                </Button>
                <Button variant="secondary" onClick={() => setRemoving(warranty)}>
                  {t("maintenance.common.remove")}
                </Button>
              </div>
            ) : null}
          </Card>
        ),
      )}
      {editing === "new" ? (
        <WarrantyForm household={household} asset={asset} legalMonths={legalMonths} onDone={() => setEditing(null)} />
      ) : writable ? (
        // Con los ajustes por cargar, la propuesta saldría sin los meses del hogar.
        <Button variant="secondary" className="self-start" disabled={settings.isPending} onClick={() => setEditing("new")} data-testid="warranty-new">
          {t("maintenance.warranties.add")}
        </Button>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        title={t("maintenance.warranties.removeTitle")}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) remove.mutate({ householdId: household.id, warrantyId: removing.id }, { onSuccess: () => setRemoving(null) });
        }}
      >
        <p>{t("maintenance.warranties.removeBody")}</p>
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </section>
  );
}
