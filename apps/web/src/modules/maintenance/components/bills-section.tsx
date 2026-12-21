import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCostField } from "@fogarr/core/client";
import type { Attachment, Cost } from "@fogarr/core/contract";
import { useBill, useBills, useCreateBill, useRemoveBill, useUpdateBill } from "@fogarr/module-maintenance/client/use-contracts";
import type { BillDetail } from "@fogarr/module-maintenance/contract";
import { CONSUMPTION_UNITS, type Bill, type Contract } from "@fogarr/module-maintenance/domain/types";
import { CostBadge, CostField, TextAreaField, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, ConfirmDialog, Icon, SelectField, TextField } from "@/ui";
import { billCreateInput, billDraftError, billToDraft, billUpdateInput, consumptionUnitFor, newBillDraft, type BillDraft, type BillDraftError } from "./contract-draft";
import { useConsumptionText } from "./contract-row";
import { LinkedFiles, PendingFiles } from "./files";
import { FormActions } from "./form-actions";
import { ErrorNote, Loaded, mayDo, PagedList, useFormat } from "./shared";

/** Alta y edición de un recibo (RF-MAN-47). «Añadir a Gastos» nace DESMARCADA, con su aviso. */
function BillForm({ household, contract, bill, onSaved, onCancel }: { household: HouseholdView; contract: Contract; bill?: BillDetail; onSaved(saved: BillDetail | undefined): void; onCancel(): void }) {
  const t = useTranslations();
  const { decimal } = useFormat();
  const today = useToday(household.timezone);
  const create = useCreateBill();
  const update = useUpdateBill();
  const [savedCost] = useState(bill?.cost ?? null);
  const cost = useCostField({ householdId: household.id, today, cost: savedCost, decimalSeparator: decimal });
  const [original] = useState<BillDraft>(() => (bill ? billToDraft(bill, consumptionUnitFor(contract), decimal) : newBillDraft(consumptionUnitFor(contract))));
  const [draft, setDraft] = useState(original);
  const [invoices, setInvoices] = useState<readonly Attachment[]>([]);
  const [problem, setProblem] = useState<BillDraftError | "cost" | null>(null);
  const mutation = bill ? update : create;
  useEffect(() => {
    // Puede haber ya un gasto recurrente de ese suministro (RF-MAN-47 c): solo si se pide.
    if (!bill) cost.set({ addToExpenses: false });
    // Solo al abrir el formulario.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const set = (patch: Partial<BillDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = billDraftError(draft) ?? (cost.output ? null : "cost");
    setProblem(found);
    if (found || !cost.output) return;
    if (!bill) {
      create.mutate(
        { householdId: household.id, contractId: contract.id, ...billCreateInput(draft, cost.output), ...(invoices.length > 0 ? { invoiceAttachmentIds: invoices.map((file) => file.id) } : {}) },
        { onSuccess: onSaved },
      );
      return;
    }
    const saved = { amountCents: bill.amountCents, date: savedCost?.date ?? bill.issuedOn, paidByMemberId: savedCost?.paidByMemberId ?? null };
    const changes = billUpdateInput(draft, original, cost.output, saved);
    if (Object.keys(changes).length === 0) onSaved(undefined);
    else update.mutate({ householdId: household.id, billId: bill.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="bill-form">
      <CostField field={cost} />
      <p className="text-sm text-muted">{t("maintenance.bills.dateHint")}</p>
      {cost.offersExpense ? (
        <p role="note" className="rounded-card border border-border p-3 text-sm text-muted" data-testid="bill-duplicate-warning">
          {t("maintenance.bills.duplicateWarning")}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("maintenance.bills.periodStart")} type="date" value={draft.periodStart} onChange={(event) => set({ periodStart: event.target.value })} />
        <TextField label={t("maintenance.bills.periodEnd")} type="date" value={draft.periodEnd} onChange={(event) => set({ periodEnd: event.target.value })} />
        <TextField label={t("maintenance.bills.consumption")} inputMode="decimal" autoComplete="off" value={draft.consumption} onChange={(event) => set({ consumption: event.target.value })} />
        <SelectField
          label={t("maintenance.bills.unit")}
          value={draft.unit}
          options={CONSUMPTION_UNITS.map((value) => ({ value, label: t(`maintenance.consumptionUnit.${value}`) }))}
          onChange={(event) => set({ unit: CONSUMPTION_UNITS.find((value) => value === event.target.value) ?? "kWh" })}
        />
      </div>
      <TextAreaField label={t("maintenance.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => set({ notes: event.target.value })} />
      {bill ? null : <PendingFiles household={household} label={t("maintenance.files.addInvoice")} files={invoices} onChange={setInvoices} />}
      <FormActions problem={problem ? t(`maintenance.bills.error.${problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}

/** Un recibo abierto: su gasto, su factura, edición y borrado. */
function BillPanel({ household, contract, bill, writable, onClose }: { household: HouseholdView; contract: Contract; bill: BillDetail; writable: boolean; onClose(): void }) {
  const t = useTranslations();
  const update = useUpdateBill();
  const remove = useRemoveBill();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [deleteExpense, setDeleteExpense] = useState(true);
  const [warning, setWarning] = useState<Cost["warning"]>(undefined);
  const target = { householdId: household.id, billId: bill.id };
  const linked = bill.cost?.status === "LINKED";
  if (editing) {
    return (
      <BillForm
        household={household}
        contract={contract}
        bill={bill}
        onCancel={() => setEditing(false)}
        onSaved={(saved) => {
          setWarning(saved?.cost?.warning);
          setEditing(false);
        }}
      />
    );
  }
  const cost = bill.cost && warning && !linked ? { ...bill.cost, warning } : bill.cost;
  return (
    <div className="flex flex-col gap-3" data-testid="bill-panel">
      {cost ? <CostBadge householdId={household.id} cost={cost} /> : null}
      {bill.notes ? <p className="text-sm break-words whitespace-pre-line">{bill.notes}</p> : null}
      <LinkedFiles
        household={household}
        entity={{ refModule: "maintenance", refType: "contractBill", refId: bill.id }}
        fileRole="invoice"
        label={t("maintenance.files.addInvoice")}
        writable={writable}
        onAdd={(invoiceAttachmentIds) => update.mutateAsync({ ...target, invoiceAttachmentIds })}
      />
      <ErrorNote error={update.error} />
      {writable ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setEditing(true)} data-testid="bill-edit">
            {t("maintenance.common.edit")}
          </Button>
          <Button variant="secondary" onClick={() => setRemoving(true)} data-testid="bill-remove">
            {t("maintenance.common.remove")}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={removing}
        title={t("maintenance.bills.removeTitle")}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => {
          setRemoving(false);
          remove.reset();
        }}
        onConfirm={() => remove.mutate({ ...target, ...(linked ? { deleteExpense } : {}) }, { onSuccess: onClose })}
      >
        <p>{t("maintenance.bills.removeBody")}</p>
        {linked ? <CheckboxField label={t("maintenance.work.deleteExpense")} description={t("maintenance.work.deleteExpenseHint")} checked={deleteExpense} onChange={(event) => setDeleteExpense(event.target.checked)} /> : null}
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </div>
  );
}

function BillRow({ household, contract, bill, writable }: { household: HouseholdView; contract: Contract; bill: Bill; writable: boolean }) {
  const t = useTranslations();
  const { date, money } = useFormat();
  const consumptionText = useConsumptionText();
  const [open, setOpen] = useState(false);
  const detail = useBill(household.id, bill.id, { enabled: open });
  const period = bill.periodStart && bill.periodEnd ? t("maintenance.warranties.range", { start: date(bill.periodStart), end: date(bill.periodEnd) }) : null;
  return (
    <li className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3" data-testid="bill-item">
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex min-h-11 w-full items-center justify-between gap-2 text-left focus-visible:outline-2 focus-visible:outline-primary" data-testid="bill-toggle">
        <span className="flex min-w-0 flex-col">
          <time dateTime={bill.issuedOn} className="font-medium">
            {date(bill.issuedOn)}
          </time>
          <span className="text-sm text-muted">
            {[period, bill.consumptionMilli === null ? null : consumptionText(bill.consumptionMilli, bill.consumptionUnit), bill.attachmentCount > 0 ? t("core.documents.fileCount", { count: bill.attachmentCount }) : null].filter(Boolean).join(" · ")}
          </span>
        </span>
        {bill.amountCents === null ? null : <span className="tabular-nums">{money(bill.amountCents, bill.currency)}</span>}
      </button>
      {open ? (
        <Loaded query={detail} notFound={t("maintenance.bills.missing")}>
          {(data) => <BillPanel household={household} contract={contract} bill={data} writable={writable} onClose={() => setOpen(false)} />}
        </Loaded>
      ) : null}
    </li>
  );
}

/** Recibos de un contrato (RF-MAN-47), de lo último a lo más antiguo. */
export function BillsSection({ household, contract }: { household: HouseholdView; contract: Contract }) {
  const t = useTranslations();
  const list = useBills(household.id, contract.id);
  const [adding, setAdding] = useState(false);
  const [notLinked, setNotLinked] = useState(false);
  const bills = (list.data?.pages ?? []).flatMap((page) => page.items);
  // Un recibo es un importe: sin poder verlos, tampoco se escriben.
  const writable = mayDo(household, "maintenance.contract.update") && can(household, "maintenance.intervention.readCosts");
  return (
    <section className="flex flex-col gap-2" data-testid="bills">
      <h2 className="text-base font-semibold">{t("maintenance.bills.title")}</h2>
      {adding ? (
        <Card>
          <h3 className="font-semibold">{t("maintenance.bills.new")}</h3>
          <BillForm
            household={household}
            contract={contract}
            onCancel={() => setAdding(false)}
            onSaved={(saved) => {
              // El aviso de que no pudo ir a Gastos solo viene en la respuesta.
              setNotLinked(Boolean(saved?.cost?.warning));
              setAdding(false);
            }}
          />
        </Card>
      ) : writable ? (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            setNotLinked(false);
            setAdding(true);
          }}
          data-testid="bill-new"
        >
          <Icon name="Plus" />
          {t("maintenance.bills.new")}
        </Button>
      ) : null}
      <output className="text-sm">{notLinked ? `${t("core.costs.notLinked")}.` : null}</output>
      <PagedList query={list} isEmpty={bills.length === 0} empty={<p className="text-sm text-muted">{t("maintenance.bills.empty")}</p>}>
        <ul className="flex flex-col gap-2">
          {bills.map((bill) => (
            <BillRow key={bill.id} household={household} contract={contract} bill={bill} writable={writable} />
          ))}
        </ul>
      </PagedList>
    </section>
  );
}
