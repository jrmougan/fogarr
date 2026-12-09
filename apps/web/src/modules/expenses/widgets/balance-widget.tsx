import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useBalances } from "@fogarr/module-expenses/client/use-balances";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card, cn } from "@/ui";
import { useMoney } from "../components/use-money";

/**
 * Widget «Saldo» (RF-GAS-56): el saldo de quien mira y, si debe, a quién le toca pagar
 * según el plan. Enlaza a la pantalla de saldos. En el hogar personal no hay saldos: no se
 * pinta (CA2).
 */
export function BalanceWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const { money } = useMoney();
  const household = useHousehold(householdId);
  const balances = useBalances(householdId);
  if (balances.isPending || household.isPending) return <WidgetLoading title={title} />;
  if (balances.isError || household.isError) {
    return (
      <WidgetError
        title={title}
        onRetry={() => {
          void balances.refetch();
          void household.refetch();
        }}
      />
    );
  }

  if (household.data.type === "PERSONAL") return null;
  const { members, myDebts, currency } = balances.data;
  const mine = members.find((member) => member.memberId === household.data.member.id);
  const balance = mine?.balanceCents ?? 0;
  const name = (memberId: string) => members.find((member) => member.memberId === memberId)?.displayName ?? "—";

  return (
    <Card title={title}>
      <p className={cn("text-2xl font-bold tabular-nums", balance < 0 ? "text-danger" : "")} data-testid="widget-balance">
        {money(balance, currency)}
      </p>
      <p className="text-sm text-muted">{balance > 0 ? t("expenses.widgets.owedToYou") : balance < 0 ? t("expenses.widgets.youOwe") : t("expenses.widgets.allSettled")}</p>
      {myDebts.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-muted">
          {myDebts.map((payment) => (
            <li key={payment.toMemberId}>{t("expenses.widgets.youPay", { to: name(payment.toMemberId), amount: money(payment.amountCents, currency) })}</li>
          ))}
        </ul>
      ) : null}
      <Link to="/h/$householdId/expenses/balances" params={{ householdId }} className="self-start text-sm text-primary hover:underline">
        {t("expenses.widgets.seeBalances")}
      </Link>
    </Card>
  );
}
