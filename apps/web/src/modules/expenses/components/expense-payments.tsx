import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useBalances } from "@fogarr/module-expenses/client/use-balances";
import { remainingCents, totalDebts } from "@fogarr/module-expenses/domain/expense-payments";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { Button } from "@/ui";
import { SettlementDialog, type SettlementDraft, type SettlementPerson } from "./settlement-dialog";
import { useMoney } from "./use-money";

type Payment = NonNullable<Expense["payments"]>[number];

/**
 * Junto a la parte de cada uno, lo que ya ha pagado de este gasto y el botón para pagarlo (RF-GAS-79). Un gasto también
 * se salda con un pago general o compensado con otro, y aquí no se ve: por eso nunca dice lo que «falta», ofrece como
 * mucho lo que se debe en total, y a quien no debe nada no le ofrece pagar.
 */
export function ExpensePaymentState({ household, expense, payment, people }: { household: HouseholdView; expense: Expense; payment: Payment; people: readonly SettlementPerson[] }) {
  const t = useTranslations();
  const { money } = useMoney();
  const balances = useBalances(household.id);
  const [draft, setDraft] = useState<SettlementDraft | null>(null);
  const me = household.member.id;
  const left = remainingCents(payment);
  const debts = totalDebts(balances.data?.members ?? []);
  const debtCents = debts.get(payment.memberId) ?? 0;
  const extraCents = payment.paidCents - payment.shareCents;
  const mode = payment.memberId === me ? "pay" : expense.paidByMemberId === me ? "received" : can(household, "expenses.settlement.manage") ? "pay" : null;
  const offers = mode !== null && left > 0 && debtCents > 0 && household.status !== "ARCHIVED" && can(household, "expenses.settlement.create");
  const states = [
    ...(extraCents > 0
      ? [t("expenses.detail.paidExtra", { extra: money(extraCents, expense.currency) })]
      : extraCents === 0
        ? [t("expenses.detail.paid")]
        : payment.paidCents > 0
          ? [t("expenses.detail.paidFor", { paid: money(payment.paidCents, expense.currency) })]
          : []),
    ...(payment.pendingCents > 0 ? [t("expenses.detail.pendingPayment", { amount: money(payment.pendingCents, expense.currency) })] : []),
  ];
  if (states.length === 0 && !offers) return null;
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2" data-testid="expense-payment">
      <span className="text-muted" data-testid="expense-payment-state">
        {states.join(" · ")}
        {payment.pendingCents > 0 && can(household, "expenses.balance.read") ? (
          <>
            {" "}
            <Link to="/h/$householdId/expenses/balances" params={{ householdId: household.id }} className="text-primary hover:underline">
              {t("expenses.detail.seePending")}
            </Link>
          </>
        ) : null}
      </span>
      {offers ? (
        <Button
          variant="secondary"
          onClick={() => setDraft({ mode, fromMemberId: payment.memberId, toMemberId: expense.paidByMemberId, amountCents: Math.min(left, debtCents), expense: { id: expense.id, description: expense.description } })}
        >
          {t(payment.memberId === me ? "expenses.detail.payMine" : expense.paidByMemberId === me ? "expenses.settlements.received" : "expenses.settlements.register")}
        </Button>
      ) : null}
      {draft ? <SettlementDialog household={household} people={people} currency={expense.currency} debts={debts} draft={draft} onClose={() => setDraft(null)} /> : null}
    </div>
  );
}
