import { useState } from "react";
import { useTranslations } from "use-intl";
import { checkCostField, useCostField, type CostFieldState } from "@fogarr/core/client";
import type { Cost } from "@fogarr/core/contract";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { amountText } from "@fogarr/module-pets/client/amount-text";
import type { CostInput } from "@fogarr/module-pets/domain/types";
import { CostField, documentsLostWith, ExpenseDocumentsNotice } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, CheckboxField, ConfirmDialog } from "@/ui";
import { ErrorNote, useFormat, usePetsConfig } from "./shared";

export interface CostSectionState {
  field: CostFieldState;
  /** ¿Lleva coste? Desmarcado, no se envía (o se quita el que había). */
  on: boolean;
  setOn(on: boolean): void;
  /** Sin permiso para ver importes no se ofrece. */
  offered: boolean;
  /** Se quita un coste que tiene un gasto: se borran los dos. */
  dropsExpense: boolean;
  /** Los documentos que se irían con ese gasto. */
  documentCount: number;
  /** Primer problema, ya traducido; con él no se guarda. */
  problem: string | null;
  /** Lo que se envía: `undefined`, nada que decir; `null`, quitar el que había. */
  output: CostInput | null | undefined;
}

/**
 * Coste de un registro (RF-MAS-110). Mientras no se elija otra, su fecha es la del registro
 * (`recordDate`); «Añadir a Gastos» nace marcada según los ajustes del módulo. `startsOn`: un alta que
 * casi siempre cuesta algo lo pide ya abierto. `proposedCents`: importe que se propone.
 */
export function useCostSection({ household, today, recordDate, cost, startsOn = false, proposedCents }: { household: HouseholdView; today: PlainDate; recordDate: string; cost?: Cost | null | undefined; startsOn?: boolean; proposedCents?: number | null | undefined }): CostSectionState {
  const t = useTranslations();
  const { decimal } = useFormat(household);
  const { settings } = usePetsConfig(household.id);
  const base = useCostField({ householdId: household.id, today, cost, decimalSeparator: decimal });
  const [chosen, setOn] = useState<boolean | null>(null);
  const on = chosen ?? (Boolean(cost) || startsOn);
  const [amount, setAmount] = useState<string | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [choice, setChoice] = useState<boolean | null>(null);
  const values = { ...base.values, amountText: amount ?? (cost ? base.values.amountText : amountText(proposedCents, decimal)), date: date ?? cost?.date ?? recordDate, addToExpenses: choice ?? (cost ? false : settings.createExpenseByDefault) };
  const { output: checked, problems } = checkCostField(values, {
    today,
    offersExpense: base.offersExpense,
    cost: cost ?? undefined,
    formerMemberIds: base.payers.filter((member) => member.status !== "ACTIVE").map((member) => member.id),
  });
  const output = base.currency ? checked : null;
  const field: CostFieldState = {
    ...base,
    values,
    problems,
    output,
    set: ({ date: nextDate, addToExpenses, amountText: nextAmount, ...patch }) => {
      // Lo que se ha escrito no desaparece porque cambie `startsOn`.
      setOn(true);
      if (nextAmount !== undefined) setAmount(nextAmount);
      if (nextDate !== undefined) setDate(nextDate);
      if (addToExpenses !== undefined) setChoice(addToExpenses);
      if (Object.keys(patch).length > 0) base.set(patch);
    },
  };
  const offered = can(household, "pets.cost.read");
  const found = problems.amount ?? problems.date ?? problems.payer;
  const same = Boolean(cost && output && output.amountCents === cost.amountCents && output.date === cost.date && output.paidByMemberId === (cost.paidByMemberId ?? household.member.id) && !output.createExpense);
  const sent = output ? { amountCents: output.amountCents, date: output.date, paidByMemberId: output.paidByMemberId, ...(output.createExpense === undefined ? {} : { createExpense: output.createExpense }) } : undefined;
  return {
    field,
    on,
    setOn,
    offered,
    documentCount: documentsLostWith(cost),
    dropsExpense: offered && !on && cost?.status === "LINKED",
    problem: offered && on ? (found ? t(`core.costs.problem.${found}`) : output ? null : t("common.loading")) : null,
    output: !offered ? undefined : on ? (same ? undefined : sent) : cost ? null : undefined,
  };
}

/** Casilla «Añadir coste» y, marcada, `<CostField>`. Con un gasto que ya no se puede cambiar, no se puede quitar. */
export function CostSection({ cost, label }: { cost: CostSectionState; label?: string }) {
  const t = useTranslations();
  if (!cost.offered) return null;
  return (
    <div className="flex flex-col gap-3">
      <CheckboxField label={label ?? t("pets.common.addCost")} checked={cost.on} disabled={cost.field.locked !== null} onChange={(event) => cost.setOn(event.target.checked)} data-testid="pets-cost-toggle" />
      {cost.on ? <CostField field={cost.field} /> : null}
      {cost.dropsExpense ? <p className="text-sm text-muted">{t("pets.common.dropsExpense")}</p> : null}
      {cost.dropsExpense ? <ExpenseDocumentsNotice count={cost.documentCount} /> : null}
    </div>
  );
}

/** Los documentos del archivador que se van con lo que se borra: cuántos, sin sus títulos. */
export function DocumentsNotice({ count }: { count: number }) {
  const t = useTranslations();
  if (count === 0) return null;
  return (
    <p role="note" className="rounded-card border border-primary p-3 text-sm" data-testid="record-documents-warning">
      {t("pets.common.documentsWarning", { count })}
    </p>
  );
}

/**
 * «Borrar» un registro, con su confirmación; si su coste tiene gasto, pregunta si se borra también
 * (RF-MAS-115). `expensesLabel`: se lleva por delante varios registros; sus gastos se conservan salvo que se marque.
 */
export function RemoveRecord({ title, description, linked = false, expensesLabel, documentCount = 0, expenseDocumentCount, pending, error, onRemove }: { title: string; description?: string; linked?: boolean; expensesLabel?: string; documentCount?: number; expenseDocumentCount?: number; pending: boolean; error: unknown; onRemove(options: { deleteExpense?: boolean }): void }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [deleteExpense, setDeleteExpense] = useState(expensesLabel === undefined);
  return (
    <>
      <Button variant="danger" className="self-start" onClick={() => setOpen(true)} data-testid="record-remove">
        {t("pets.common.remove")}
      </Button>
      <ConfirmDialog open={open} title={title} confirmLabel={t("pets.common.remove")} cancelLabel={t("common.cancel")} danger pending={pending} onConfirm={() => onRemove(linked ? { deleteExpense } : {})} onCancel={() => setOpen(false)}>
        {description ? <p>{description}</p> : null}
        {linked ? <CheckboxField label={expensesLabel ?? t("pets.common.deleteExpense")} description={t("pets.common.deleteExpenseHint")} checked={deleteExpense} onChange={(event) => setDeleteExpense(event.target.checked)} /> : null}
        <DocumentsNotice count={documentCount} />
        {linked && deleteExpense ? <ExpenseDocumentsNotice several={expensesLabel !== undefined} count={expenseDocumentCount} /> : null}
        <ErrorNote error={error} />
      </ConfirmDialog>
    </>
  );
}
