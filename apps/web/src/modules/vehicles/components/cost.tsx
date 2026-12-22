import { useState } from "react";
import { useTranslations } from "use-intl";
import { checkCostField, useCostField, type CostFieldState } from "@fogarr/core/client";
import type { Cost } from "@fogarr/core/contract";
import type { CostOptions } from "@fogarr/module-vehicles/domain/types";
import { CostField, useToday, documentsLostWith, ExpenseDocumentsNotice } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, CheckboxField, ConfirmDialog } from "@/ui";
import { ErrorNote, useFormat } from "./shared";

export interface RecordCostState {
  field: CostFieldState;
  /** Tiene importe: sin él no hay coste y no se pregunta nada más. */
  active: boolean;
  /** Se vacía el importe de un registro cuyo coste tiene un gasto: se borran los dos. */
  dropsExpense: boolean;
  /** Documentos de ese gasto, que se irían con él. */
  documentCount?: number | undefined;
  /** Primer problema, ya traducido; con él no se guarda. */
  problem: string | null;
  /** Lo que se envía en `cost`; `undefined` si no hay nada que decir. */
  options: CostOptions | undefined;
}

/**
 * Coste de un registro cuyo importe y fecha son campos del propio registro (`amountCents`): pagador y
 * «Añadir a Gastos», marcada según los ajustes del módulo (RF-VEH-39).
 */
export function useRecordCost({ household, amountText, date, cost, createByDefault }: { household: HouseholdView; amountText: string; date: string; cost?: Cost | null | undefined; createByDefault: boolean }): RecordCostState {
  const t = useTranslations();
  const { decimal } = useFormat();
  const today = useToday(household.timezone);
  const base = useCostField({ householdId: household.id, today, cost, decimalSeparator: decimal });
  const [choice, setChoice] = useState<boolean | null>(null);
  const active = amountText.trim() !== "";
  const values = { ...base.values, amountText, date, addToExpenses: choice ?? (cost ? false : createByDefault) };
  const { output, problems } = checkCostField(values, {
    today,
    offersExpense: base.offersExpense,
    cost: cost ?? undefined,
    formerMemberIds: base.payers.filter((member) => member.status !== "ACTIVE").map((member) => member.id),
  });
  const field: CostFieldState = {
    ...base,
    values,
    problems,
    output,
    set: ({ addToExpenses, ...patch }) => {
      if (addToExpenses !== undefined) setChoice(addToExpenses);
      if (Object.keys(patch).length > 0) base.set(patch);
    },
  };
  const found = problems.amount ?? problems.date ?? problems.payer;
  const options: CostOptions = {};
  // En un coste guardado solo viaja lo que cambia: repetir el pagador volvería a tocar su gasto.
  if (output && (!cost || output.paidByMemberId !== (cost.paidByMemberId ?? household.member.id))) options.paidByMemberId = output.paidByMemberId;
  if (output?.createExpense !== undefined && (!cost || output.createExpense)) options.createExpense = output.createExpense;
  return {
    field,
    active,
    dropsExpense: !active && cost?.status === "LINKED",
    documentCount: documentsLostWith(cost),
    problem: active && found ? t(`core.costs.problem.${found}`) : null,
    options: active && Object.keys(options).length > 0 ? options : undefined,
  };
}

/** Pagador y «Añadir a Gastos», en cuanto hay importe. */
export function RecordCost({ cost }: { cost: RecordCostState }) {
  const t = useTranslations();
  if (cost.dropsExpense) {
    return (
      <>
        <p className="text-sm text-muted">{t("vehicles.common.dropsExpense")}</p>
        <ExpenseDocumentsNotice count={cost.documentCount} />
      </>
    );
  }
  return cost.active ? <CostField field={cost.field} optionsOnly /> : null;
}

/** «Borrar» un registro, con su confirmación; si su coste tiene gasto, pregunta si se borra también. */
export function RemoveRecord({ title, description, cost, pending, error, onRemove }: { title: string; description?: string; cost?: Cost | null; pending: boolean; error: unknown; onRemove(options: { deleteExpense?: boolean }): void }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [deleteExpense, setDeleteExpense] = useState(true);
  const linked = cost?.status === "LINKED";
  return (
    <>
      <Button variant="danger" className="self-start" onClick={() => setOpen(true)} data-testid="record-remove">
        {t("vehicles.common.remove")}
      </Button>
      <ConfirmDialog open={open} title={title} confirmLabel={t("vehicles.common.remove")} cancelLabel={t("common.cancel")} danger pending={pending} onConfirm={() => onRemove(linked ? { deleteExpense } : {})} onCancel={() => setOpen(false)}>
        {description ? <p>{description}</p> : null}
        {linked ? <CheckboxField label={t("vehicles.common.deleteExpense")} description={t("vehicles.common.deleteExpenseHint")} checked={deleteExpense} onChange={(event) => setDeleteExpense(event.target.checked)} /> : null}
        {linked && deleteExpense ? <ExpenseDocumentsNotice count={documentsLostWith(cost)} /> : null}
        <ErrorNote error={error} />
      </ConfirmDialog>
    </>
  );
}
