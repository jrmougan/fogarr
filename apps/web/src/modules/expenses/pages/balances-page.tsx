import { useTranslations } from "use-intl";
import { useBalances } from "@fogarr/module-expenses/client/use-balances";
import type { HouseholdView } from "@/core/household";
import { Button, Card, cn } from "@/ui";
import { ExpensesTabs } from "../components/expenses-tabs";
import { useMoney } from "../components/use-money";

/**
 * Saldos (RF-GAS-35) y plan «quién paga a quién» (RF-GAS-36). Todavía sin liquidaciones:
 * el plan es informativo; «Pagar» y «Me han pagado» llegarán con ellas (apartado 3.5).
 */
export function BalancesPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const { money } = useMoney();
  const balances = useBalances(household.id);
  const name = (memberId: string) => balances.data?.members.find((member) => member.memberId === memberId)?.displayName ?? "—";

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-balances">
      <h1 className="text-xl font-bold">{t("expenses.nav.balances")}</h1>
      <ExpensesTabs household={household} />
      {balances.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {balances.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.balances.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void balances.refetch()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {balances.data ? (
        <>
          <Card title={t("expenses.balances.members")}>
            <ul className="flex flex-col gap-2" data-testid="balance-list">
              {balances.data.members.map((member) => (
                <li key={member.memberId} className="flex items-center justify-between gap-3 rounded-card border border-border p-3" data-member={member.displayName}>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">
                      {member.displayName}
                      {member.memberId === household.member.id ? <span className="text-muted"> · {t("core.member.you")}</span> : null}
                    </span>
                    <span className="text-sm text-muted">
                      {member.balanceCents > 0 ? t("expenses.balances.isOwed") : member.balanceCents < 0 ? t("expenses.balances.owes") : t("expenses.balances.settled")}
                      {member.status === "FORMER" ? ` · ${t("expenses.balances.former")}` : ""}
                      {member.hasAccount ? "" : ` · ${t("core.member.noAccount")}`}
                    </span>
                  </span>
                  <span className={cn("font-semibold tabular-nums", member.balanceCents < 0 ? "text-danger" : "")} data-testid="balance-amount">
                    {money(member.balanceCents, balances.data.currency)}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title={t("expenses.balances.plan")}>
            {balances.data.plan.length === 0 ? (
              <p className="text-sm text-muted" data-testid="plan-empty">
                {t("expenses.balances.planEmpty")}
              </p>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="payment-plan">
                {balances.data.plan.map((payment) => (
                  <li
                    key={`${payment.fromMemberId}:${payment.toMemberId}`}
                    className={cn("flex items-center justify-between gap-3 rounded-card border border-border p-3 text-sm", payment.fromMemberId === household.member.id ? "border-primary" : "")}
                  >
                    <span>{t("expenses.balances.pays", { from: name(payment.fromMemberId), to: name(payment.toMemberId) })}</span>
                    <span className="font-semibold tabular-nums">{money(payment.amountCents, balances.data.currency)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-sm text-muted">{t("expenses.balances.planHint")}</p>
          </Card>
        </>
      ) : null}
    </div>
  );
}
