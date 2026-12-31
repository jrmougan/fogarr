import { useTranslations } from "use-intl";
import { useEffect } from "react";
import { useHouseholds } from "@fogarr/core/client";
import { useExpense, useExpenseFormKey } from "@fogarr/module-expenses/client/use-expenses";
import { useStoredReceiptScan } from "@fogarr/module-expenses/client/use-receipt";
import type { HouseholdView } from "@/core/household";
import { Button, Card, SelectField } from "@/ui";
import { ExpenseForm } from "../components/expense-form";
import { SettledBalanceNotice } from "../components/settled-balance-notice";
import { SettlingNotice } from "../components/settling-notice";

/**
 * Solo un hogar `ACTIVE` admite apuntar, editar o revisar gastos (RF-GAS-09). En `SETTLING` o
 * `ARCHIVED` no se pinta el formulario: el servidor lo rechazaría al guardar y se perdería lo
 * tecleado. El aviso del estado lo dan `SettlingNotice` y la franja del hogar.
 */
export function NotWritable({ onDone }: { onDone(): void }) {
  const t = useTranslations();
  return (
    <Card>
      <p className="text-sm" data-testid="expense-form-not-writable">
        {t("expenses.form.notWritable")}
      </p>
      <Button variant="secondary" className="self-start" onClick={onDone}>
        {t("expenses.form.notWritableBack")}
      </Button>
    </Card>
  );
}

/**
 * Alta de un gasto (`/expenses/new`, RF-GAS-01). Al guardar vuelve al inicio del módulo,
 * salvo que parezca un ticket ya apuntado (RF-GAS-01 CA9): abre el gasto (`onDuplicate`), que lo avisa.
 * Con más de un hogar se elige el de destino (RF-GAS-03 CA3): cambiarlo lleva al alta de
 * ese hogar, con sus categorías y sus miembros. `?household=personal` (`preferPersonal`)
 * lleva al hogar personal; `?scan=1` (`scan`), al ticket.
 */
export function ExpenseNewPage({ household, preferPersonal = false, scan = false, onDone, onDuplicate, onHousehold }: { household: HouseholdView; preferPersonal?: boolean; scan?: boolean; onDone(): void; onDuplicate?(expenseId: string): void; onHousehold(householdId: string): void }) {
  const t = useTranslations();
  const households = useHouseholds();
  // Solo los hogares en los que se puede escribir; el actual va siempre.
  const targets = (households.data?.items ?? []).filter((item) => item.id === household.id || item.status === "ACTIVE");
  const personalId = targets.find((item) => item.type === "PERSONAL")?.id;
  const redirect = preferPersonal && personalId !== undefined && personalId !== household.id ? personalId : null;
  useEffect(() => {
    if (redirect) onHousehold(redirect);
  }, [redirect, onHousehold]);

  return (
    <div className="flex flex-col gap-4" data-testid="expense-new-page">
      <h1 className="text-xl font-bold">{t("expenses.form.newTitle")}</h1>
      <SettlingNotice household={household} />
      {targets.length > 1 ? (
        <SelectField
          label={t("expenses.form.household")}
          value={household.id}
          onChange={(event) => onHousehold(event.target.value)}
          options={targets.map((item) => ({ value: item.id, label: item.type === "PERSONAL" ? t("expenses.form.householdPersonal", { name: item.name }) : item.name }))}
        />
      ) : null}
      {household.status === "ACTIVE" ? <ExpenseForm key={household.id} household={household} focusReceipt={scan} onSaved={(saved) => (saved.possibleDuplicateId && onDuplicate ? onDuplicate(saved.id) : onDone())} onCancel={onDone} /> : <NotWritable onDone={onDone} />}
    </div>
  );
}

/** Edición de un gasto (`/expenses/{expenseId}/edit`, RF-GAS-04). Al guardar vuelve al detalle. */
export function ExpenseEditPage({ household, expenseId, onDone }: { household: HouseholdView; expenseId: string; onDone(): void }) {
  const t = useTranslations();
  const expense = useExpense(household.id, expenseId);
  const form = useExpenseFormKey(expense.refetch);
  return (
    <div className="flex flex-col gap-4" data-testid="expense-edit-page">
      <h1 className="text-xl font-bold">{t("expenses.form.editTitle")}</h1>
      <SettlingNotice household={household} />
      {expense.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {expense.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.detail.notFound")}
          </p>
        </Card>
      ) : null}
      {household.status !== "ACTIVE" ? <NotWritable onDone={onDone} /> : null}
      {household.status === "ACTIVE" && expense.data?.affectsSettledBalance ? <SettledBalanceNotice action="edit" /> : null}
      {/* La clave solo cambia con «Volver a cargar»: al guardar, el gasto se vuelve a leer y el formulario no debe desmontarse antes de navegar (RF-GAS-04 CA5). */}
      {household.status === "ACTIVE" && expense.data ? <ExpenseForm key={form.key} household={household} expense={expense.data} onSaved={onDone} onCancel={onDone} onReload={form.reload} /> : null}
    </div>
  );
}

/**
 * Revisar el ticket que el servidor leyó en segundo plano (`/expenses/{expenseId}/review`,
 * RF-GAS-75 CA2): adonde lleva el aviso «Ticket listo para revisar». Es la edición del gasto
 * con esa lectura abierta en «Ticket detectado», sin volver a llamar al proveedor. Si ya no hay
 * nada que revisar (se guardó, se descartó o cambió el ticket), lo dice y lleva al detalle.
 */
export function ExpenseReviewPage({ household, expenseId, onDone }: { household: HouseholdView; expenseId: string; onDone(): void }) {
  const t = useTranslations();
  const expense = useExpense(household.id, expenseId);
  const form = useExpenseFormKey(expense.refetch);
  const scanId = expense.data?.pendingReceiptReview?.scanId ?? null;
  const stored = useStoredReceiptScan(household.id, scanId);
  return (
    <div className="flex flex-col gap-4" data-testid="expense-review-page">
      <h1 className="text-xl font-bold">{t("expenses.receipt.reviewReady")}</h1>
      <SettlingNotice household={household} />
      {household.status !== "ACTIVE" ? <NotWritable onDone={onDone} /> : null}
      {expense.isPending || (scanId !== null && stored.isPending) ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {expense.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.detail.notFound")}
          </p>
        </Card>
      ) : null}
      {expense.data && scanId === null ? (
        <Card>
          <p className="text-sm" data-testid="receipt-review-gone">
            {t("expenses.receipt.reviewGone")}
          </p>
          <Button variant="secondary" className="self-start" onClick={onDone}>
            {t("expenses.detail.back")}
          </Button>
        </Card>
      ) : null}
      {stored.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("expenses.receipt.reviewLoadError")}
        </p>
      ) : null}
      {household.status === "ACTIVE" && expense.data && stored.data && expense.data.affectsSettledBalance ? <SettledBalanceNotice action="edit" /> : null}
      {household.status === "ACTIVE" && expense.data && stored.data ? <ExpenseForm key={form.key} household={household} expense={expense.data} storedScan={stored.data} onSaved={onDone} onCancel={onDone} onReload={form.reload} /> : null}
    </div>
  );
}
