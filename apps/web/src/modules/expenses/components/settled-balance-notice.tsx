import { useTranslations } from "use-intl";

/**
 * Aviso de que editar o borrar este gasto cambiará un saldo ya liquidado (RF-GAS-04 CA6,
 * RF-GAS-05 CA5). Lo decide el servidor (`affectsSettledBalance`); aquí solo se pinta.
 */
export function SettledBalanceNotice({ action }: { action: "edit" | "delete" }) {
  const t = useTranslations();
  return (
    <p role="note" className="rounded-card border border-primary p-3 text-sm" data-testid="expense-settled-warning">
      {t(action === "edit" ? "expenses.detail.settledEditWarning" : "expenses.detail.settledDeleteWarning")}
    </p>
  );
}
