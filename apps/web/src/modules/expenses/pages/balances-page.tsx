import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useBalances } from "@fogarr/module-expenses/client/use-balances";
import { usePendingSettlements, useProposedTotals } from "@fogarr/module-expenses/client/use-settlements";
import { balanceSentence } from "@fogarr/module-expenses/domain/balance-summary";
import { totalDebts } from "@fogarr/module-expenses/domain/expense-payments";
import type { MemberBalance } from "@fogarr/module-expenses/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, cn } from "@/ui";
import { useMemberBalanceText } from "../components/balance-text";
import { ExpensesTabs } from "../components/expenses-tabs";
import { SettlementActions } from "../components/settlement-actions";
import { SettlementDialog, type SettlementDraft } from "../components/settlement-dialog";
import { ProposedHint, SettlementRow, useSettlementSentence } from "../components/settlement-row";
import { useMoney } from "../components/use-money";

/**
 * Saldos (RF-GAS-35), plan «quién paga a quién» (RF-GAS-36) y saldar (apartado 6.4): en mis
 * filas del plan, «Pagar»; «Me han pagado» registra un pago recibido ya confirmado; los
 * pagos pendientes se confirman o se rechazan aquí mismo. Los permisos solo ocultan botones.
 */
export function BalancesPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const { money } = useMoney();
  // fogarr propone los pagos un momento después de empezar a saldar cuentas: aparecen sin recargar.
  const poll = household.status === "SETTLING";
  const balances = useBalances(household.id, { poll });
  const seesSettlements = can(household, "expenses.settlement.read");
  const pending = usePendingSettlements(household.id, { enabled: seesSettlements, poll });
  const [draft, setDraft] = useState<SettlementDraft | null>(null);
  const me = household.member.id;
  const proposed = useProposedTotals(household.id, balances.data, { enabled: seesSettlements });
  // Quien salió en paz no está en los saldos, pero un tutor pudo responder de sus partes.
  const everyone = useMembers(household.id, { includeInactive: true });
  const name = (memberId: string) =>
    balances.data?.members.find((member) => member.memberId === memberId)?.displayName ?? everyone.data?.items.find((member) => member.id === memberId)?.displayName ?? "—";
  const sentence = useSettlementSentence(me, name);
  const declares = household.status !== "ARCHIVED" && can(household, "expenses.settlement.create");
  const manages = can(household, "expenses.settlement.manage");

  const balanceText = useMemberBalanceText(name);
  // Lo pendiente de confirmar va junto al saldo: evita pagar dos veces (RF-GAS-35 CA4). La frase
  // la arma `balanceSentence` del paquete, la misma que usan los widgets.
  const stateOf = (member: MemberBalance) => {
    const extra = [...(member.status === "FORMER" ? [t("expenses.balances.former")] : []), ...(!member.hasAccount ? [t("core.member.noAccount")] : [])];
    return balanceText(member, balanceSentence(member, "other", proposed?.get(member.memberId)), balances.data?.currency ?? "EUR", extra);
  };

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
                      {member.memberId === me ? <span className="text-muted"> · {t("core.member.you")}</span> : null}
                    </span>
                    <span className="text-sm text-muted" data-testid="balance-state">
                      {stateOf(member)}
                    </span>
                    {/* De quién responde como tutor (RF-GAS-19): ya está dentro de su saldo, no se suma aparte. */}
                    {(member.assumed ?? []).flatMap((item) => [
                      ...(item.amountCents > 0 ? [{ key: "assumed", amountCents: item.amountCents }] : []),
                      ...(item.carriedCents > 0 ? [{ key: "carried", amountCents: item.carriedCents }] : []),
                    ].map(({ key, amountCents }) => (
                      <span key={`${item.memberId}:${key}`} className="text-xs text-muted" data-testid={`balance-${key}`}>
                        {t(`expenses.guardians.${key}`, { name: name(item.memberId), amount: money(amountCents, balances.data.currency) })}
                      </span>
                    )))}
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
                {/* Sin plan puede haber deudas ya cubiertas por pagos pendientes, como los que se proponen al saldar cuentas. */}
                {t(balances.data.members.some((member) => member.balanceCents !== 0) ? "expenses.balances.planCovered" : "expenses.balances.planEmpty")}
              </p>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="payment-plan">
                {balances.data.plan.map((payment) => {
                  // «Pagar» en mis filas; «Me han pagado» en las que cobro yo; un administrador registra las de otros.
                  const mode = payment.fromMemberId === me ? "pay" : payment.toMemberId === me ? "received" : manages ? "pay" : null;
                  return (
                    <li
                      key={`${payment.fromMemberId}:${payment.toMemberId}`}
                      className={cn("flex flex-wrap items-center justify-between gap-3 rounded-card border border-border p-3 text-sm", payment.fromMemberId === me ? "border-primary" : "")}
                    >
                      <span className="min-w-0 flex-1">{t("expenses.balances.pays", { from: name(payment.fromMemberId), to: name(payment.toMemberId) })}</span>
                      <span className="font-semibold tabular-nums">{money(payment.amountCents, balances.data.currency)}</span>
                      {declares && mode ? (
                        <Button
                          variant={payment.fromMemberId === me ? "primary" : "secondary"}
                          onClick={() => setDraft({ mode, fromMemberId: payment.fromMemberId, toMemberId: payment.toMemberId, amountCents: payment.amountCents })}
                        >
                          {t(payment.fromMemberId === me ? "expenses.settlements.pay" : payment.toMemberId === me ? "expenses.settlements.received" : "expenses.settlements.register")}
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="text-sm text-muted">{t("expenses.balances.planHint")}</p>
            {declares && balances.data.members.length > 1 ? (
              <div className="flex flex-wrap gap-2" data-testid="settle-actions">
                <Button variant="secondary" onClick={() => setDraft({ mode: "pay" })}>
                  {t("expenses.settlements.pay")}
                </Button>
                <Button variant="secondary" onClick={() => setDraft({ mode: "received" })}>
                  {t("expenses.settlements.received")}
                </Button>
              </div>
            ) : null}
          </Card>

          {seesSettlements ? (
            <Card title={t("expenses.settlements.pendingTitle")}>
              {pending.isError ? (
                <p role="alert" className="text-sm text-danger">
                  {t("expenses.settlements.loadError")}
                </p>
              ) : null}
              {pending.data && pending.data.items.length === 0 ? (
                <p className="text-sm text-muted" data-testid="pending-empty">
                  {t("expenses.settlements.pendingEmpty")}
                </p>
              ) : null}
              {pending.data && pending.data.items.length > 0 ? (
                <ul className="flex flex-col gap-2" data-testid="pending-settlements">
                  {pending.data.items.map((settlement) => (
                    <SettlementRow key={settlement.id} householdId={household.id} settlement={settlement} sentence={sentence(settlement)}>
                      <ProposedHint settlement={settlement} meId={me} name={name} />
                      <SettlementActions householdId={household.id} settlement={settlement} only={["confirm", "reject", "cancel"]} />
                    </SettlementRow>
                  ))}
                </ul>
              ) : null}
              <Link to="/h/$householdId/expenses/settlements" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
                {t("expenses.settlements.history")}
              </Link>
            </Card>
          ) : null}

          {draft ? <SettlementDialog household={household} people={balances.data.members} currency={balances.data.currency} debts={totalDebts(balances.data.members)} draft={draft} onClose={() => setDraft(null)} /> : null}
        </>
      ) : null}
    </div>
  );
}
