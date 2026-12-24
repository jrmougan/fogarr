import { useFormatter, useTranslations } from "use-intl";
import { BALANCE_PART_SEPARATOR, type BalancePart } from "@fogarr/module-expenses/domain/balance-summary";
import type { MemberBalance } from "@fogarr/module-expenses/domain/types";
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

/**
 * Lo mismo para el saldo de un miembro que puede tener tutores (RF-GAS-19): «A cargo de Ana y Dani» en vez de
 * «En paz», que haría creer que nadie paga lo suyo. Si le deben algo, se dicen las dos cosas.
 */
export function useMemberBalanceText(name: (memberId: string) => string) {
  const t = useTranslations();
  const format = useFormatter();
  const text = useBalanceText();
  return (member: Pick<MemberBalance, "balanceCents" | "guardianMemberIds">, parts: readonly BalancePart[], currency: string, extra: readonly string[] = []) => {
    const guardians = member.guardianMemberIds ?? [];
    if (guardians.length === 0) return text(parts, currency, extra);
    const inCharge = t("expenses.guardians.inChargeOf", { names: format.list(guardians.map(name)) });
    // El primer trozo es siempre el del saldo.
    if (member.balanceCents === 0) return [inCharge, text(parts.slice(1), currency, extra)].filter(Boolean).join(BALANCE_PART_SEPARATOR);
    return text(parts, currency, [inCharge, ...extra]);
  };
}
