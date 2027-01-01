import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useSettlement } from "@fogarr/module-expenses/client/use-settlements";
import { ActivityTimeline } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { SettlementActions } from "../components/settlement-actions";
import { SettlementDialog } from "../components/settlement-dialog";
import { isProposed, ProposedHint, useSettlementLabels, useSettlementSentence } from "../components/settlement-row";
import { useMoney } from "../components/use-money";

/**
 * Detalle de un pago (RF-GAS-43): importe, estado, de quién a quién, fecha, método, quién lo
 * registró y quién lo resolvió (RF-GAS-41 CA1), con las acciones que la API me permite. Es
 * el destino de los avisos de pago. Si se registró para pagar un gasto, lo enlaza (RF-GAS-79); no hay «gastos
 * cubiertos» deducidos: un pago sin enlazar es a cuenta.
 */
export function SettlementDetailPage({ household, settlementId }: { household: HouseholdView; settlementId: string }) {
  const t = useTranslations();
  const format = useFormatter();
  const { money, date } = useMoney();
  const labels = useSettlementLabels();
  const settlement = useSettlement(household.id, settlementId);
  const members = useMembers(household.id, { includeInactive: true });
  const [editing, setEditing] = useState(false);
  const name = (memberId: string | null) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? t("expenses.detail.unknownMember");
  const sentence = useSettlementSentence(household.member.id, name);

  const back = (
    <Link to="/h/$householdId/expenses/settlements" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-muted hover:underline">
      ← {t("expenses.settlements.history")}
    </Link>
  );
  if (settlement.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  if (settlement.isError || !settlement.data) {
    return (
      <div className="flex flex-col gap-4" data-testid="settlement-missing">
        {back}
        <Card>
          <p role="alert" className="text-sm text-muted">
            {t("expenses.settlements.notFound")}
          </p>
        </Card>
      </div>
    );
  }
  const data = settlement.data;
  const people = (members.data?.items ?? []).map((member) => ({ memberId: member.id, displayName: member.displayName, status: member.status === "ACTIVE" ? "ACTIVE" : "FORMER" }));

  return (
    <div className="flex flex-col gap-4" data-testid="settlement-detail" data-status={data.status}>
      {back}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold break-words">{sentence(data)}</h1>
          <p className="text-sm text-muted">{date(data.date)}</p>
        </div>
        <p className="text-2xl font-bold tabular-nums" data-testid="settlement-amount">
          {money(data.amountCents, data.currency)}
        </p>
      </header>

      <Card>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted">{t("expenses.settlements.status")}</dt>
          <dd data-testid="settlement-status">{labels.status(data.status, data.origin)}</dd>
          <dt className="text-muted">{t("expenses.settlements.from")}</dt>
          <dd data-testid="settlement-from">{name(data.fromMemberId)}</dd>
          <dt className="text-muted">{t("expenses.settlements.to")}</dt>
          <dd data-testid="settlement-to">{name(data.toMemberId)}</dd>
          {isProposed(data) ? null : (
            <>
              <dt className="text-muted">{t("expenses.settlements.method")}</dt>
              <dd>{labels.method(data.method)}</dd>
            </>
          )}
          {data.expense ? (
            <>
              <dt className="text-muted">{t("expenses.settlements.expense")}</dt>
              <dd className="min-w-0 break-words" data-testid="settlement-expense">
                <Link to="/h/$householdId/expenses/$expenseId" params={{ householdId: household.id, expenseId: data.expense.id }} className="text-primary hover:underline">
                  {data.expense.description}
                </Link>
              </dd>
            </>
          ) : null}
          <dt className="text-muted">{t("expenses.settlements.registeredBy")}</dt>
          <dd data-testid="settlement-registered-by">{data.origin === "CLOSING" ? t("expenses.settlements.registeredByClosing") : name(data.createdByMemberId)}</dd>
          {data.resolvedAt ? (
            <>
              <dt className="text-muted">{t("expenses.settlements.resolvedBy")}</dt>
              <dd data-testid="settlement-resolved-by">
                {name(data.resolvedByMemberId)} · {format.dateTime(new Date(data.resolvedAt), { dateStyle: "medium", timeStyle: "short" })}
              </dd>
            </>
          ) : null}
          {data.rejectionReason ? (
            <>
              <dt className="text-muted">{t("expenses.settlements.rejectionReason")}</dt>
              <dd className="break-words whitespace-pre-wrap">{data.rejectionReason}</dd>
            </>
          ) : null}
          {data.note ? (
            <>
              <dt className="text-muted">{t("expenses.form.notes")}</dt>
              <dd className="break-words whitespace-pre-wrap">{data.note}</dd>
            </>
          ) : null}
        </dl>
        <ProposedHint settlement={data} meId={household.member.id} name={name} />
      </Card>

      <SettlementActions householdId={household.id} settlement={data} onEdit={() => setEditing(true)} />
      <ActivityTimeline household={household} entity={{ moduleId: "expenses", entityType: "settlement", entityId: data.id }} />
      {editing ? <SettlementDialog household={household} people={people} currency={data.currency} draft={{ mode: "edit", settlement: data }} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}
