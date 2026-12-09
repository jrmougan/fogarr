import { useTranslations } from "use-intl";
import { useExpense } from "@fogarr/module-expenses/client/use-expenses";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { ExpenseForm } from "../components/expense-form";

/** Alta de un gasto (`/expenses/new`, RF-GAS-01). Al guardar vuelve al inicio del módulo. */
export function ExpenseNewPage({ household, onDone }: { household: HouseholdView; onDone(): void }) {
  const t = useTranslations();
  return (
    <div className="flex flex-col gap-4" data-testid="expense-new-page">
      <h1 className="text-xl font-bold">{t("expenses.form.newTitle")}</h1>
      <ExpenseForm household={household} onSaved={onDone} onCancel={onDone} />
    </div>
  );
}

/** Edición de un gasto (`/expenses/{expenseId}/edit`, RF-GAS-04). Al guardar vuelve al detalle. */
export function ExpenseEditPage({ household, expenseId, onDone }: { household: HouseholdView; expenseId: string; onDone(): void }) {
  const t = useTranslations();
  const expense = useExpense(household.id, expenseId);
  return (
    <div className="flex flex-col gap-4" data-testid="expense-edit-page">
      <h1 className="text-xl font-bold">{t("expenses.form.editTitle")}</h1>
      {expense.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {expense.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.detail.notFound")}
          </p>
        </Card>
      ) : null}
      {/* Sin `key` por versión: al guardar, el gasto se vuelve a leer y el formulario no debe desmontarse antes de navegar. */}
      {expense.data ? <ExpenseForm household={household} expense={expense.data} onSaved={onDone} onCancel={onDone} /> : null}
    </div>
  );
}
