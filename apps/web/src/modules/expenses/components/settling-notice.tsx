import { useTranslations } from "use-intl";
import type { HouseholdView } from "@/core/household";

/**
 * Aviso de hogar «saldando cuentas» (`SETTLING`, RF-GAS-09): no se apuntan, editan ni borran
 * gastos, pero se declaran y confirman pagos. Solo informa: quien corta es el servidor.
 */
export function SettlingNotice({ household }: { household: Pick<HouseholdView, "status"> }) {
  const t = useTranslations();
  if (household.status !== "SETTLING") return null;
  return (
    <p className="rounded-card border border-border bg-surface px-3 py-2 text-sm text-muted" data-testid="expenses-settling-notice">
      {t("expenses.settling.notice")}
    </p>
  );
}
