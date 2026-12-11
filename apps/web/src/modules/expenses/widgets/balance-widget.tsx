import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useBalances } from "@fogarr/module-expenses/client/use-balances";
import { balanceSummary } from "@fogarr/module-expenses/domain/balance-summary";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card, cn } from "@/ui";
import { useBalanceText } from "../components/balance-text";
import { useMoney } from "../components/use-money";

/**
 * Widget «Tu saldo» (RF-GAS-56): el saldo real de quien mira con lo pendiente de confirmar al
 * lado (RF-GAS-35 CA4: «Debes 40,00 € · 40,00 € pendientes de confirmación») y, si hay más de
 * dos miembros, el saldo de cada uno. Todo sale de `balanceSummary` del paquete, igual que en la
 * aplicación; el plan «quién paga a quién» está en la pantalla de saldos. En el hogar personal
 * no hay saldos: no se pinta (CA2).
 */
export function BalanceWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const { money } = useMoney();
  const text = useBalanceText();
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
  const { currency } = balances.data;
  const summary = balanceSummary(balances.data, household.data.member.id);

  return (
    <Card title={title}>
      <p className={cn("text-2xl font-bold tabular-nums", summary.balanceCents < 0 ? "text-danger" : "")} data-testid="widget-balance">
        {money(summary.balanceCents, currency)}
      </p>
      <p className="text-sm text-muted" data-testid="widget-balance-sentence">
        {text(summary.sentence, currency)}
      </p>
      {summary.members ? (
        <ul className="flex flex-col gap-1 text-sm" aria-label={t("expenses.widgets.everyone")} data-testid="widget-balance-members">
          {summary.members.map((row) => (
            <li key={row.memberId} className="flex flex-wrap justify-between gap-x-3" data-testid={`widget-balance-member-${row.memberId}`}>
              <span className="font-medium">{row.isMe ? t("expenses.widgets.you") : row.displayName}</span>
              <span className={row.balanceCents < 0 ? "text-danger" : "text-muted"}>{text(row.sentence, currency, row.former ? [t("expenses.balances.former")] : [])}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <Link to="/h/$householdId/expenses/balances" params={{ householdId }} className="self-start text-sm text-primary hover:underline">
        {t("expenses.widgets.seeBalances")}
      </Link>
    </Card>
  );
}
