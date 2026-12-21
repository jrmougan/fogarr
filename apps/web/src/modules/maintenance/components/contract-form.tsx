import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import type { Attachment } from "@fogarr/core/contract";
import { useCreateContract, useUpdateContract } from "@fogarr/module-maintenance/client/use-contracts";
import { contractContactKinds, contractDetailFields } from "@fogarr/module-maintenance/domain/contracts";
import { MAINTENANCE_BILLING_PERIODS, MAINTENANCE_CONTRACT_KINDS, type Contract, type Property } from "@fogarr/module-maintenance/domain/types";
import { ContactPicker, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { contractCreateInput, contractDraftError, contractToDraft, contractUpdateInput, newContractDraft, OTHER_HOLDER, type ContractDraft, type ContractDraftError } from "./contract-draft";
import { AssetField, PropertyField } from "./fields";
import { PendingFiles } from "./files";
import { FormActions } from "./form-actions";
import { useFormat } from "./shared";

const DECIMAL_FIELDS: readonly string[] = ["contractedPowerW", "insuredBuildingCents", "insuredContentsCents"];

/** Titular: un miembro del hogar o un nombre escrito (RF-MAN-45 b). */
function HolderField({ householdId, draft, original, set }: { householdId: string; draft: ContractDraft; original: ContractDraft; set(patch: Partial<ContractDraft>): void }) {
  const t = useTranslations();
  const members = useMembers(householdId, { includeInactive: true });
  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || member.id === original.holder);
  return (
    <>
      <SelectField
        label={t("maintenance.contracts.holder")}
        value={draft.holder}
        options={[{ value: "", label: t("maintenance.contracts.noHolder") }, ...people.map((member) => ({ value: member.id, label: member.displayName })), { value: OTHER_HOLDER, label: t("maintenance.contracts.otherHolder") }]}
        onChange={(event) => set({ holder: event.target.value })}
      />
      {draft.holder === OTHER_HOLDER ? <TextField label={t("maintenance.contracts.holderName")} value={draft.holderName} maxLength={120} autoComplete="off" required onChange={(event) => set({ holderName: event.target.value })} /> : null}
    </>
  );
}

/** Los campos propios del tipo elegido (RF-MAN-45 c). */
function DetailFields({ draft, set }: { draft: ContractDraft; set(patch: Partial<ContractDraft>): void }) {
  const t = useTranslations();
  return contractDetailFields(draft.kind).map((field) => (
    <TextField
      key={field}
      label={t(`maintenance.contracts.detail.${field}`)}
      value={draft.details[field]}
      autoComplete="off"
      {...(DECIMAL_FIELDS.includes(field) ? { inputMode: "decimal" as const } : { maxLength: field === "assistancePhone" ? 40 : 80 })}
      {...(field === "assistancePhone" ? { type: "tel" } : {})}
      onChange={(event) => set({ details: { ...draft.details, [field]: event.target.value } })}
    />
  ));
}

/** Alta y edición de un contrato (RF-MAN-45 y 46). Con tipo, nombre y vivienda basta. */
export function ContractForm({
  household,
  properties,
  contract,
  preset = {},
  onSaved,
  onCancel,
}: {
  household: HouseholdView;
  properties: readonly Property[];
  contract?: Contract;
  preset?: { propertyId?: string | undefined };
  onSaved(contractId: string): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const { decimal } = useFormat();
  const create = useCreateContract();
  const update = useUpdateContract();
  const [original] = useState<ContractDraft>(() => (contract ? contractToDraft(contract, decimal) : newContractDraft(preset)));
  const [draft, setDraft] = useState(original);
  const [files, setFiles] = useState<readonly Attachment[]>([]);
  const [problem, setProblem] = useState<ContractDraftError | null>(null);
  const withCosts = can(household, "maintenance.intervention.readCosts");
  const mutation = contract ? update : create;
  const set = (patch: Partial<ContractDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = contractDraftError(draft);
    setProblem(found);
    if (found) return;
    if (!contract) {
      create.mutate(
        { householdId: household.id, ...contractCreateInput(draft, withCosts), ...(files.length > 0 ? { documentAttachmentIds: files.map((file) => file.id) } : {}) },
        { onSuccess: (saved) => onSaved(saved.id) },
      );
      return;
    }
    const changes = contractUpdateInput(draft, original, withCosts);
    if (Object.keys(changes).length === 0) onSaved(contract.id);
    else update.mutate({ householdId: household.id, contractId: contract.id, ...changes }, { onSuccess: (saved) => onSaved(saved.id) });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="contract-form">
      <Card>
        <SelectField
          label={t("maintenance.contracts.kind")}
          value={draft.kind}
          options={MAINTENANCE_CONTRACT_KINDS.map((value) => ({ value, label: t(`maintenance.contractKind.${value}`) }))}
          onChange={(event) => {
            const kind = MAINTENANCE_CONTRACT_KINDS.find((value) => value === event.target.value) ?? "OTHER";
            // El elemento cubierto deja de estar en pantalla: no puede enviarse sin que se vea.
            set({ kind, ...(kind === "SERVICE_CONTRACT" || original.coveredAssetId ? {} : { coveredAssetId: "" }) });
          }}
        />
        <TextField label={t("maintenance.contracts.name")} hint={t("maintenance.contracts.nameHint")} value={draft.name} maxLength={120} required onChange={(event) => set({ name: event.target.value })} />
        <PropertyField properties={properties} value={draft.propertyId} onChange={(propertyId) => set({ propertyId, coveredAssetId: "" })} />
        {can(household, "core.contact.read") ? <ContactPicker household={household} value={draft.contactId} onChange={(contactId) => set({ contactId })} kinds={contractContactKinds(draft.kind)} label={t("maintenance.contracts.company")} /> : null}
        <TextField label={t("maintenance.contracts.number")} value={draft.contractNumber} maxLength={80} autoComplete="off" onChange={(event) => set({ contractNumber: event.target.value })} />
        <HolderField householdId={household.id} draft={draft} original={original} set={set} />
        <DetailFields draft={draft} set={set} />
        {/* Lo que cubre un contrato de mantenimiento (RF-MAN-45 d). */}
        {(draft.kind === "SERVICE_CONTRACT" || original.coveredAssetId) && can(household, "maintenance.asset.read") ? (
          <div className="flex flex-col gap-1">
            <AssetField
              householdId={household.id}
              propertyId={draft.propertyId || undefined}
              value={draft.coveredAssetId}
              current={contract?.coveredAssetId && contract.coveredAssetName ? { id: contract.coveredAssetId, name: contract.coveredAssetName } : undefined}
              onChange={(coveredAssetId) => set({ coveredAssetId })}
            />
            <p className="text-sm text-muted">{t("maintenance.contracts.coveredHint")}</p>
          </div>
        ) : null}
      </Card>
      <Card>
        <TextField label={t("maintenance.contracts.startDate")} type="date" value={draft.startDate} onChange={(event) => set({ startDate: event.target.value })} />
        <TextField label={t("maintenance.contracts.renewalDate")} hint={t("maintenance.contracts.renewalDateHint")} type="date" value={draft.renewalDate} onChange={(event) => set({ renewalDate: event.target.value })} />
        {draft.renewalDate ? (
          <>
            <CheckboxField label={t("maintenance.contracts.autoRenews")} description={t("maintenance.contracts.autoRenewsHint")} checked={draft.autoRenews} onChange={(event) => set({ autoRenews: event.target.checked })} />
            <TextField label={t("maintenance.contracts.termMonths")} type="number" inputMode="numeric" min={1} max={600} value={draft.termMonths} onChange={(event) => set({ termMonths: event.target.value })} />
            <TextField label={t("maintenance.contracts.noticeDays")} hint={t("maintenance.contracts.noticeDaysHint")} type="number" inputMode="numeric" min={0} max={366} value={draft.noticeDays} onChange={(event) => set({ noticeDays: event.target.value })} />
          </>
        ) : null}
        <TextField label={t("maintenance.contracts.commitmentEndDate")} type="date" value={draft.commitmentEndDate} onChange={(event) => set({ commitmentEndDate: event.target.value })} />
      </Card>
      <Card>
        {withCosts ? <TextField label={t("maintenance.contracts.amount")} hint={t("maintenance.contracts.amountHint")} inputMode="decimal" autoComplete="off" value={draft.amountText} onChange={(event) => set({ amountText: event.target.value })} /> : null}
        <SelectField
          label={t("maintenance.contracts.billingPeriod")}
          value={draft.billingPeriod}
          options={[{ value: "", label: t("maintenance.contracts.noPeriod") }, ...MAINTENANCE_BILLING_PERIODS.map((value) => ({ value, label: t(`maintenance.billingPeriod.${value}`) }))]}
          onChange={(event) => set({ billingPeriod: MAINTENANCE_BILLING_PERIODS.find((value) => value === event.target.value) ?? "" })}
        />
        <TextAreaField label={t("maintenance.common.notes")} value={draft.notes} maxLength={4_000} onChange={(event) => set({ notes: event.target.value })} />
        {contract ? null : <PendingFiles household={household} label={t("maintenance.files.addDocument")} files={files} onChange={setFiles} />}
      </Card>
      <FormActions problem={problem ? t(`maintenance.contracts.error.${problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
