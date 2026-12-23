import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useContract, useEndContract, useRemoveContract, useRenewContract, useReopenContract, useUpdateContract } from "@fogarr/module-maintenance/client/use-contracts";
import { useInvalidateMaintenance } from "@fogarr/module-maintenance/client/use-invalidate";
import { nextRenewalDate } from "@fogarr/module-maintenance/domain/contracts";
import { MAINTENANCE_BILLING_PERIODS, MAINTENANCE_CONTRACT_KINDS, type Contract } from "@fogarr/module-maintenance/domain/types";
import { errorStatus } from "@/core/api";
import { ActivityTimeline, ExpenseDocumentsNotice, telHref, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, ConfirmDialog, TextField } from "@/ui";
import { BillsSection } from "../components/bills-section";
import { RenewalText } from "../components/contract-row";
import { ContractYears } from "../components/contract-years";
import { LinkedFiles } from "../components/files";
import { centsText, parseCents, thousandthsText } from "../components/numbers";
import { ChildPage } from "../components/page";
import { actionLinkClass, Badge, ContactLine, DataRow, ErrorNote, linkClass, Loaded, mayDo, useFormat, useMemberName } from "../components/shared";
import { useEnumLabel } from "../components/task-text";

/**
 * «Renovar» (F-05, RF-MAN-46 c): un periodo más y, si cambia, el importe. Envía la renovación que se
 * VE; se monta con `key` en ella, así que si otra persona la movió propone desde la nueva.
 */
function RenewDialog({ household, contract, renewalDate, pending, error, onConfirm, onCancel }: { household: HouseholdView; contract: Contract; renewalDate: string; pending: boolean; error: unknown; onConfirm(input: { newRenewalDate: string; amountCents?: number | null }): void; onCancel(): void }) {
  const t = useTranslations();
  const { date, decimal } = useFormat();
  const [value, setValue] = useState<string>(() => nextRenewalDate(renewalDate, contract.termMonths));
  const [amount, setAmount] = useState(() => centsText(contract.amountCents, decimal));
  const withCosts = can(household, "maintenance.intervention.readCosts");
  const amountCents = amount.trim() === "" ? null : parseCents(amount);
  const amountInvalid = amount.trim() !== "" && amountCents === null;
  return (
    <ConfirmDialog
      open
      title={t("maintenance.contracts.renewTitle", { name: contract.name })}
      confirmLabel={t("maintenance.contracts.renew")}
      cancelLabel={t("common.cancel")}
      pending={pending}
      confirmDisabled={!isPlainDate(value) || value <= renewalDate || amountInvalid}
      onConfirm={() => onConfirm({ newRenewalDate: value, ...(withCosts && amountCents !== contract.amountCents ? { amountCents } : {}) })}
      onCancel={onCancel}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="renew-contract">
        <ErrorNote error={error} />
        <p>{t("maintenance.contracts.renewBody", { date: date(renewalDate) })}</p>
        <TextField label={t("maintenance.contracts.newRenewalDate")} type="date" value={value} required onChange={(event) => setValue(event.target.value)} />
        {withCosts ? (
          <TextField
            label={t("maintenance.contracts.amount")}
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            {...(amountInvalid ? { hint: t("maintenance.contracts.error.amount"), "aria-invalid": true as const } : {})}
          />
        ) : null}
      </div>
    </ConfirmDialog>
  );
}

function EndDialog({ contract, today, pending, error, onConfirm, onCancel }: { contract: Contract; today: string; pending: boolean; error: unknown; onConfirm(endedOn: string): void; onCancel(): void }) {
  const t = useTranslations();
  const [value, setValue] = useState(today);
  return (
    <ConfirmDialog open title={t("maintenance.contracts.endTitle", { name: contract.name })} confirmLabel={t("maintenance.contracts.end")} cancelLabel={t("common.cancel")} pending={pending} confirmDisabled={!isPlainDate(value)} onConfirm={() => onConfirm(value)} onCancel={onCancel}>
      <p>{t("maintenance.contracts.endBody")}</p>
      <TextField label={t("maintenance.contracts.endDate")} type="date" value={value} required onChange={(event) => setValue(event.target.value)} />
      <ErrorNote error={error} />
    </ConfirmDialog>
  );
}

function ContractData({ household, contract }: { household: HouseholdView; contract: Contract }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, decimal, money } = useFormat();
  const memberName = useMemberName(household.id);
  const { details } = contract;
  const amount = contract.amountCents === null ? null : money(contract.amountCents, contract.currency);
  const period = contract.billingPeriod ? label("billingPeriod", contract.billingPeriod, MAINTENANCE_BILLING_PERIODS) : null;
  const insured = (cents: number | undefined) => (cents === undefined ? null : money(cents, contract.currency));
  return (
    <Card>
      <dl className="flex flex-col gap-2">
        <DataRow label={t("maintenance.contracts.kind")}>{label("contractKind", contract.kind, MAINTENANCE_CONTRACT_KINDS)}</DataRow>
        <DataRow label={t("maintenance.contracts.company")}>{contract.contact ? <ContactLine household={household} contact={contract.contact} /> : null}</DataRow>
        <DataRow label={t("maintenance.contracts.number")}>{contract.contractNumber}</DataRow>
        <DataRow label={t("maintenance.contracts.holder")}>{contract.holderMemberId ? memberName(contract.holderMemberId) : contract.holderName}</DataRow>
        <DataRow label={t("maintenance.common.property")}>{contract.propertyName}</DataRow>
        <DataRow label={t("maintenance.contracts.covers")}>
          {contract.coveredAssetId && contract.coveredAssetName ? (
            <Link to="/h/$householdId/maintenance/assets/$assetId" params={{ householdId: household.id, assetId: contract.coveredAssetId }} className={linkClass}>
              {contract.coveredAssetName}
            </Link>
          ) : null}
        </DataRow>
        <DataRow label={t("maintenance.contracts.amount")}>{[amount, period].filter(Boolean).join(" · ")}</DataRow>
        <DataRow label={t("maintenance.contracts.startDate")}>{contract.startDate ? date(contract.startDate) : null}</DataRow>
        <DataRow label={t("maintenance.contracts.termMonths")}>{contract.renewalDate ? contract.termMonths : null}</DataRow>
        <DataRow label={t("maintenance.contracts.commitmentEndDate")}>{contract.commitmentEndDate ? date(contract.commitmentEndDate) : null}</DataRow>
        <DataRow label={t("maintenance.contracts.detail.cups")}>{details.cups}</DataRow>
        <DataRow label={t("maintenance.contracts.detail.contractedPowerW")}>{thousandthsText(details.contractedPowerW, decimal)}</DataRow>
        <DataRow label={t("maintenance.contracts.detail.tariff")}>{details.tariff}</DataRow>
        <DataRow label={t("maintenance.contracts.detail.insuredBuildingCents")}>{insured(details.insuredBuildingCents)}</DataRow>
        <DataRow label={t("maintenance.contracts.detail.insuredContentsCents")}>{insured(details.insuredContentsCents)}</DataRow>
        <DataRow label={t("maintenance.contracts.detail.assistancePhone")}>
          {details.assistancePhone ? (
            <a href={telHref(details.assistancePhone)} className={linkClass}>
              {details.assistancePhone}
            </a>
          ) : null}
        </DataRow>
        <DataRow label={t("maintenance.common.notes")}>{contract.notes}</DataRow>
      </dl>
    </Card>
  );
}

function ContractDetail({ household, contract, onRemoved }: { household: HouseholdView; contract: Contract; onRemoved(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const invalidate = useInvalidateMaintenance();
  const renew = useRenewContract();
  const end = useEndContract();
  const reopen = useReopenContract();
  const update = useUpdateContract();
  const remove = useRemoveContract();
  const [dialog, setDialog] = useState<"renew" | "end" | "remove" | null>(null);
  const [deleteExpense, setDeleteExpense] = useState(true);
  const target = { householdId: household.id, contractId: contract.id };
  const writable = mayDo(household, "maintenance.contract.update");
  const active = contract.status === "ACTIVE";
  const { renewalDate } = contract;
  const close = () => {
    setDialog(null);
    renew.reset();
    end.reset();
    remove.reset();
  };
  // Otra persona lo renovó, lo dio de baja o lo borró: se dice y se vuelve a leer.
  const onError = (error: unknown) => {
    if (errorStatus(error) === 409 || errorStatus(error) === 404) void invalidate();
  };
  return (
    <>
      <header className="flex flex-col gap-2">
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold break-words">
          {contract.name}
          {active ? contract.expiresSoon ? <Badge tone="primary">{t("maintenance.contracts.soon")}</Badge> : null : <Badge data-testid="contract-ended">{t("maintenance.contractStatus.ENDED")}</Badge>}
        </h1>
        <RenewalText contract={contract} today={today} />
      </header>
      {writable ? (
        <div className="flex flex-wrap gap-2">
          {active && renewalDate ? (
            <Button onClick={() => setDialog("renew")} data-testid="contract-renew">
              {t("maintenance.contracts.renew")}
            </Button>
          ) : null}
          {active ? (
            <Button variant="secondary" onClick={() => setDialog("end")} data-testid="contract-end">
              {t("maintenance.contracts.end")}
            </Button>
          ) : (
            <Button variant="secondary" disabled={reopen.isPending} onClick={() => reopen.mutate(target, { onError })} data-testid="contract-reopen">
              {t("maintenance.contracts.reopen")}
            </Button>
          )}
        </div>
      ) : null}
      <ErrorNote error={reopen.error} />
      <ContractData household={household} contract={contract} />
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("maintenance.contracts.documents")}</h2>
        <LinkedFiles
          household={household}
          entity={{ refModule: "maintenance", refType: "contract", refId: contract.id }}
          fileRole="document"
          label={t("maintenance.files.addDocument")}
          writable={writable}
          onAdd={(documentAttachmentIds) => update.mutateAsync({ ...target, documentAttachmentIds })}
        />
        <ErrorNote error={update.error} />
      </section>
      <ContractYears contract={contract} />
      <BillsSection household={household} contract={contract} />
      <ActivityTimeline household={household} entity={{ moduleId: "maintenance", entityType: "contract", entityId: contract.id }} />
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {writable ? (
          <Link to="/h/$householdId/maintenance/contracts/$contractId/edit" params={{ householdId: household.id, contractId: contract.id }} className={actionLinkClass} data-testid="contract-edit">
            {t("maintenance.common.edit")}
          </Link>
        ) : null}
        {mayDo(household, "maintenance.contract.delete") ? (
          <Button variant="danger" onClick={() => setDialog("remove")} data-testid="contract-remove">
            {t("maintenance.common.remove")}
          </Button>
        ) : null}
      </footer>
      {dialog === "renew" && renewalDate ? (
        <RenewDialog
          key={renewalDate}
          household={household}
          contract={contract}
          renewalDate={renewalDate}
          pending={renew.isPending}
          error={renew.error}
          onCancel={close}
          onConfirm={(input) => renew.mutate({ ...target, currentRenewalDate: renewalDate, ...input }, { onSuccess: close, onError })}
        />
      ) : null}
      {dialog === "end" ? <EndDialog contract={contract} today={today} pending={end.isPending} error={end.error} onCancel={close} onConfirm={(endedOn) => end.mutate({ ...target, endedOn }, { onSuccess: close, onError })} /> : null}
      <ConfirmDialog
        open={dialog === "remove"}
        title={t("maintenance.contracts.removeTitle", { name: contract.name })}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => remove.mutate({ ...target, ...(contract.billCount > 0 ? { deleteExpense } : {}) }, { onSuccess: onRemoved })}
      >
        <p>{t("maintenance.contracts.removeBody", { count: contract.billCount })}</p>
        {contract.billCount > 0 ? <CheckboxField label={t("maintenance.contracts.deleteExpenses")} description={t("maintenance.work.deleteExpenseHint")} checked={deleteExpense} onChange={(event) => setDeleteExpense(event.target.checked)} /> : null}
        {contract.billCount > 0 && deleteExpense ? <ExpenseDocumentsNotice several count={contract.expenseDocumentCount} /> : null}
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </>
  );
}

/** Ficha de un contrato (`/contracts/{contractId}`, RF-MAN-45 a 47). */
export function ContractDetailPage({ household, contractId, onRemoved }: { household: HouseholdView; contractId: string; onRemoved(): void }) {
  const t = useTranslations();
  const contract = useContract(household.id, contractId);
  return (
    <ChildPage household={household} parent="contracts" testId="contract-page">
      <Loaded query={contract} notFound={t("maintenance.contracts.missing")}>
        {(data) => <ContractDetail key={data.id} household={household} contract={data} onRemoved={onRemoved} />}
      </Loaded>
    </ChildPage>
  );
}
