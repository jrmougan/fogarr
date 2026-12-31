import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { usePendingSettlements } from "@fogarr/module-expenses/client/use-settlements";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card } from "@/ui";
import { SettlementActions } from "../components/settlement-actions";
import { ProposedHint, useSettlementSentence } from "../components/settlement-row";
import { useMoney } from "../components/use-money";

/**
 * Widget «Pagos por confirmar» (RF-GAS-56): los pagos pendientes que me toca resolver, con
 * «Confirmar» y «Rechazar», y los que yo he declarado y siguen esperando. En el hogar
 * personal no hay pagos: no se pinta (CA2).
 */
export function PendingSettlementsWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const { money } = useMoney();
  const household = useHousehold(householdId);
  const personal = household.data?.type === "PERSONAL";
  const members = useMembers(householdId, { includeInactive: true });
  const pending = usePendingSettlements(householdId, { enabled: household.isSuccess && !personal });
  const me = household.data?.member.id ?? "";
  const name = (memberId: string) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? "—";
  const sentence = useSettlementSentence(me, name);

  if (personal) return null;
  if (pending.isPending || household.isPending) return <WidgetLoading title={title} />;
  if (pending.isError || household.isError) return <WidgetError title={title} onRetry={() => void pending.refetch()} />;
  // Los que puedo resolver yo, primero; después, los míos que esperan a otra persona.
  const mine = pending.data.items.filter((settlement) => settlement.can.confirm || settlement.fromMemberId === me || settlement.toMemberId === me);
  const items = [...mine.filter((settlement) => settlement.can.confirm), ...mine.filter((settlement) => !settlement.can.confirm)];

  return (
    <Card title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-muted" data-testid="widget-pending-empty">
          {t("expenses.settlements.pendingEmpty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="widget-pending">
          {items.map((settlement) => (
            <li key={settlement.id} className="flex flex-col gap-2 text-sm" data-settlement={settlement.id}>
              <Link to="/h/$householdId/expenses/settlements/$settlementId" params={{ householdId, settlementId: settlement.id }} className="flex min-h-11 items-center justify-between gap-3 hover:underline">
                <span className="min-w-0">{sentence(settlement)}</span>
                <span className="font-medium tabular-nums">{money(settlement.amountCents, settlement.currency)}</span>
              </Link>
              <ProposedHint settlement={settlement} meId={me} name={name} />
              <SettlementActions householdId={householdId} settlement={settlement} only={["confirm", "reject"]} />
            </li>
          ))}
        </ul>
      )}
      <Link to="/h/$householdId/expenses/balances" params={{ householdId }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
        {t("expenses.widgets.seeBalances")}
      </Link>
    </Card>
  );
}
