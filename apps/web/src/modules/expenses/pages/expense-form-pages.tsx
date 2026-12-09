import { useTranslations } from "use-intl";
import { useEffect } from "react";
import { useHouseholds } from "@fogarr/core/client";
import { useExpense } from "@fogarr/module-expenses/client/use-expenses";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField } from "@/ui";
import { ExpenseForm } from "../components/expense-form";

/**
 * Alta de un gasto (`/expenses/new`, RF-GAS-01). Al guardar vuelve al inicio del módulo.
 * Con más de un hogar se elige el de destino (RF-GAS-03 CA3): cambiarlo lleva al alta de
 * ese hogar, con sus categorías y sus miembros. `?household=personal` (`preferPersonal`)
 * lleva al hogar personal.
 */
export function ExpenseNewPage({ household, preferPersonal = false, onDone, onHousehold }: { household: HouseholdView; preferPersonal?: boolean; onDone(): void; onHousehold(householdId: string): void }) {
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
      {targets.length > 1 ? (
        <SelectField
          label={t("expenses.form.household")}
          value={household.id}
          onChange={(event) => onHousehold(event.target.value)}
          options={targets.map((item) => ({ value: item.id, label: item.type === "PERSONAL" ? t("expenses.form.householdPersonal", { name: item.name }) : item.name }))}
        />
      ) : null}
      <ExpenseForm key={household.id} household={household} onSaved={onDone} onCancel={onDone} />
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
