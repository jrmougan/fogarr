import { useFormatter, useTranslations } from "use-intl";
import { useMoney } from "./use-money";

/**
 * Quién paga la parte de un miembro con tutores (RF-GAS-19): «La pagan Ana (5,00 €) y Dani (5,00 €)». A quien no
 * le toca nada (una parte de un céntimo entre dos) no se le nombra.
 */
export function GuardianCharges({ charges, currency, name }: { charges: ReadonlyArray<{ memberId: string; amountCents: number }>; currency: string; name: (memberId: string) => string }) {
  const t = useTranslations();
  const format = useFormatter();
  const { money } = useMoney();
  const paying = charges.filter((charge) => charge.amountCents > 0);
  if (paying.length === 0) return null;
  return (
    <p className="w-full text-xs text-muted" data-testid="guardian-charges">
      {t("expenses.guardians.charged", {
        count: paying.length,
        names: format.list(paying.map((charge) => t("expenses.guardians.chargedItem", { name: name(charge.memberId), amount: money(charge.amountCents, currency) }))),
      })}
    </p>
  );
}
