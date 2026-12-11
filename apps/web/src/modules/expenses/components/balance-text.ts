import { useTranslations } from "use-intl";
import { BALANCE_PART_SEPARATOR, type BalancePart } from "@fogarr/module-expenses/domain/balance-summary";
import { useMoney } from "./use-money";

/**
 * Traduce la frase de un saldo (`balanceSentence` / `balanceSummary` del paquete): cada trozo es
 * una clave i18n con su importe. No calcula nada: solo da texto y formato a lo que llega.
 */
export function useBalanceText() {
  const t = useTranslations();
  const { money } = useMoney();
  return (parts: readonly BalancePart[], currency: string, extra: readonly string[] = []) =>
    [...parts.map((part) => (part.amountCents === undefined ? t(part.key) : t(part.key, { amount: money(part.amountCents, currency) }))), ...extra].join(BALANCE_PART_SEPARATOR);
}
