import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import type { Attachment } from "@fogarr/core/contract";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { useCreateInsurancePolicy, useRenewInsurancePolicy, useUpdateInsurancePolicy } from "@fogarr/module-vehicles/client/use-insurance";
import type { PolicyDetail } from "@fogarr/module-vehicles/contract";
import { VEHICLE_INSURANCE_COVERAGES, VEHICLE_PAYMENT_FREQUENCIES, type VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { ContactPicker, TextAreaField, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { RecordCost, useRecordCost } from "./cost";
import { AmountField, DateField, FormActions } from "./fields";
import { PendingFiles } from "./files";
import { parseCents } from "./numbers";
import { newPolicyDraft, policyCreateInput, policyProblem, policyToDraft, policyUpdateInput, renewalDraft, yearFrom, type PolicyDraft } from "./policy-draft";
import { useCurrency, useFormat, useVehiclesConfig } from "./shared";

const INSURER_KINDS = ["insurer"] as const;
const ASSISTANCE_KINDS = ["roadsideAssistance", "insurer"] as const;

/** «12,50 € más que el periodo anterior» (RF-VEH-24 c). */
export function useDeltaText(householdId: string): (deltaCents: number) => string {
  const t = useTranslations();
  const { money } = useFormat();
  const currency = useCurrency(householdId);
  return (delta) => (delta === 0 ? t("vehicles.insurance.deltaSame") : currency ? t(delta > 0 ? "vehicles.insurance.deltaUp" : "vehicles.insurance.deltaDown", { amount: money(Math.abs(delta), currency) }) : "");
}

/** Alta, edición (`policy`) y renovación (`renews`) de una póliza (RF-VEH-23 y RF-VEH-24). */
export function PolicyForm({ household, vehicle, policy, renews, onSaved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; policy?: PolicyDetail; renews?: PolicyDetail; onSaved(saved: PolicyDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const deltaText = useDeltaText(household.id);
  const { settings } = useVehiclesConfig(household.id);
  const create = useCreateInsurancePolicy();
  const renew = useRenewInsurancePolicy();
  const update = useUpdateInsurancePolicy();
  const mutation = policy ? update : renews ? renew : create;
  const members = useMembers(household.id, { includeInactive: true }).data?.items ?? [];
  const [draft, setDraft] = useState<PolicyDraft>(() => (policy ? policyToDraft(policy, decimal) : renews ? renewalDraft(renews, decimal) : newPolicyDraft(today)));
  // En un alta, el fin sigue al inicio hasta que se escribe otro.
  const [followsStart, setFollowsStart] = useState(!policy && !renews);
  const [documents, setDocuments] = useState<readonly Attachment[]>([]);
  const [shown, setShown] = useState(false);
  // Un gasto no puede tener fecha futura: una póliza que aún no empieza se guarda sin él.
  const startsLater = draft.startDate > addToPlainDate(today, { days: 1 });
  const cost = useRecordCost({ household, amountText: draft.amount, date: draft.startDate, cost: policy?.cost, createByDefault: settings.createExpenseByDefault.insurancePolicy && !startsLater });
  const found = policyProblem(draft, !policy);
  const problem = found ? t(`vehicles.insurance.error.${found}`) : cost.problem;
  const amountCents = parseCents(draft.amount);
  const set = (patch: Partial<PolicyDraft>) => setDraft((current) => ({ ...current, ...patch }));

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setShown(problem !== null);
    if (problem !== null) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    if (policy) {
      const changes = policyUpdateInput(draft, policy, decimal, cost.options);
      if (Object.keys(changes).length === 0) onCancel();
      else update.mutate({ ...target, policyId: policy.id, ...changes }, { onSuccess: onSaved });
      return;
    }
    const input = { ...target, ...policyCreateInput(draft, draft.insurerContactId ?? "", cost.options), ...(documents.length > 0 ? { documentAttachmentIds: documents.map((file) => file.id) } : {}) };
    if (renews) renew.mutate({ ...input, policyId: renews.id }, { onSuccess: onSaved });
    else create.mutate(input, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="policy-form">
      <Card>
        {can(household, "core.contact.read") ? <ContactPicker household={household} value={draft.insurerContactId} onChange={(insurerContactId) => set({ insurerContactId })} kinds={INSURER_KINDS} label={t("vehicles.insurance.field.insurer")} /> : null}
        <TextField label={t("vehicles.insurance.field.policyNumber")} value={draft.policyNumber} maxLength={60} autoComplete="off" onChange={(event) => set({ policyNumber: event.target.value })} />
        <DateField
          label={t("vehicles.insurance.field.startDate")}
          value={draft.startDate}
          required
          onChange={(startDate) => set({ startDate, ...(followsStart ? { endDate: yearFrom(startDate) } : {}) })}
        />
        <DateField
          label={t("vehicles.insurance.field.endDate")}
          hint={t("vehicles.insurance.field.endHint")}
          value={draft.endDate}
          min={draft.startDate}
          required
          onChange={(endDate) => {
            setFollowsStart(false);
            set({ endDate });
          }}
        />
        <SelectField
          label={t("vehicles.insurance.field.coverage")}
          value={draft.coverage}
          options={VEHICLE_INSURANCE_COVERAGES.map((value) => ({ value, label: t(`vehicles.coverage.${value}`) }))}
          onChange={(event) => set({ coverage: VEHICLE_INSURANCE_COVERAGES.find((value) => value === event.target.value) ?? "OTHER" })}
        />
        <AmountField householdId={household.id} label={t("vehicles.insurance.field.excess")} value={draft.excess} onChange={(excess) => set({ excess })} />
      </Card>
      <Card>
        <AmountField
          householdId={household.id}
          label={t("vehicles.insurance.field.premium")}
          value={draft.amount}
          disabled={cost.field.locked !== null}
          hint={renews && renews.amountCents !== null && amountCents !== null && draft.amount.trim() !== "" ? deltaText(amountCents - renews.amountCents) : undefined}
          onChange={(amount) => set({ amount })}
        />
        <SelectField
          label={t("vehicles.insurance.field.paymentFrequency")}
          value={draft.paymentFrequency}
          options={VEHICLE_PAYMENT_FREQUENCIES.map((value) => ({ value, label: t(`vehicles.paymentFrequency.${value}`) }))}
          onChange={(event) => set({ paymentFrequency: VEHICLE_PAYMENT_FREQUENCIES.find((value) => value === event.target.value) ?? "ANNUAL" })}
        />
        <RecordCost cost={cost} />
        {startsLater && cost.active && cost.field.offersExpense ? (
          <p role="note" className="text-sm text-muted" data-testid="policy-deferred">
            {t("vehicles.insurance.deferred")}
          </p>
        ) : null}
        <CheckboxField label={t("vehicles.insurance.field.autoRenews")} checked={draft.autoRenews} onChange={(event) => set({ autoRenews: event.target.checked })} />
      </Card>
      <Card>
        <SelectField
          label={t("vehicles.insurance.field.policyholder")}
          value={draft.policyholderMemberId ?? ""}
          options={[{ value: "", label: t("vehicles.insurance.nobody") }, ...members.filter((member) => member.status === "ACTIVE" || member.id === draft.policyholderMemberId).map((member) => ({ value: member.id, label: member.displayName }))]}
          onChange={(event) => set({ policyholderMemberId: event.target.value || null })}
        />
        {can(household, "core.contact.read") ? (
          <>
            <ContactPicker household={household} value={draft.assistanceContactId} onChange={(assistanceContactId) => set({ assistanceContactId })} kinds={ASSISTANCE_KINDS} label={t("vehicles.insurance.field.assistance")} />
            <p className="text-sm text-muted">{t("vehicles.insurance.field.assistanceHint")}</p>
          </>
        ) : null}
        <TextAreaField label={t("vehicles.insurance.field.notes")} value={draft.notes} maxLength={5_000} onChange={(event) => set({ notes: event.target.value })} />
        {policy ? null : <PendingFiles household={household} label={t("vehicles.insurance.addDocument")} files={documents} onChange={setDocuments} />}
      </Card>
      <FormActions problem={shown ? problem : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} {...(renews ? { label: t("vehicles.insurance.renew") } : {})} />
    </form>
  );
}
