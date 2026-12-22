import { useTranslations } from "use-intl";
import type { CostFieldProblem, CostFieldState } from "@fogarr/core/client";
import { CheckboxField, SelectField, TextField } from "@/ui";

/**
 * Campo de coste de cualquier entidad `costable` (RF-NUC-125): importe, fecha, pagador y la
 * casilla «Añadir a Gastos». El estado lo lleva `useCostField`, que crea el formulario del
 * módulo: `field.output` es lo que envía al guardar (`null` si no es válido). `optionsOnly`: el
 * importe y la fecha ya son campos del formulario y aquí solo van el pagador y la casilla.
 */
export function CostField({ field, optionsOnly = false }: { field: CostFieldState; optionsOnly?: boolean }) {
  const t = useTranslations();
  const { values, problems } = field;
  if (!field.currency) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  const invalid = (problem: CostFieldProblem | undefined) => (problem ? { hint: t(`core.costs.problem.${problem}`), "aria-invalid": true as const } : {});
  return (
    <div className="flex flex-col gap-3" data-testid="cost-field">
      {optionsOnly ? null : (
        <>
          <TextField
            label={t("core.costs.amount", { currency: field.currency })}
            value={values.amountText}
            onChange={(event) => field.set({ amountText: event.target.value })}
            disabled={field.locked !== null}
            inputMode="decimal"
            autoComplete="off"
            required
            // Vacío todavía no es un error: no se puede guardar, pero no se riñe antes de teclear.
            {...invalid(values.amountText.trim() === "" ? undefined : problems.amount)}
          />
          <TextField label={t("core.costs.date")} type="date" disabled={field.locked !== null} value={values.date} onChange={(event) => field.set({ date: event.target.value })} required {...invalid(problems.date)} />
        </>
      )}
      <SelectField
        label={t("core.costs.paidBy")}
        disabled={field.locked !== null}
        value={values.paidByMemberId}
        onChange={(event) => field.set({ paidByMemberId: event.target.value })}
        options={field.payers.map((member) => ({
          value: member.id,
          label: member.isSelf
            ? `${member.displayName} (${t("core.member.you")})`
            : member.status === "ACTIVE"
              ? member.displayName
              : t("core.costs.formerPayer", { name: member.displayName }),
        }))}
        {...invalid(problems.payer)}
      />
      {field.offersExpense ? (
        <CheckboxField
          label={t("core.costs.addToExpenses")}
          description={t("core.costs.addToExpensesHint")}
          checked={values.addToExpenses}
          onChange={(event) => field.set({ addToExpenses: event.target.checked })}
          data-testid="cost-add-to-expenses"
        />
      ) : null}
      {field.settling ? (
        <p role="note" className="rounded-card border border-border p-3 text-sm text-muted" data-testid="cost-settling">
          {t("core.costs.settling")}
        </p>
      ) : null}
      {field.locked ? (
        <p role="note" className="rounded-card border border-border p-3 text-sm text-muted" data-testid="cost-locked">
          {t(`core.costs.locked.${field.locked}`)}
        </p>
      ) : null}
      {field.settled && !field.locked ? (
        <p role="note" className="rounded-card border border-primary p-3 text-sm" data-testid="cost-settled-warning">
          {t("core.costs.settledWarning")}
        </p>
      ) : null}
    </div>
  );
}
