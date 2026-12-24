import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useSettlements } from "@fogarr/module-expenses/client/use-settlements";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { ExpensesTabs } from "../components/expenses-tabs";
import { SettlementActions } from "../components/settlement-actions";
import { ProposedHint, SettlementRow, useSettlementSentence } from "../components/settlement-row";

/**
 * Historial de pagos (RF-GAS-43): todos, en cualquier estado, por fecha descendente, con
 * «Cargar más». Los pendientes que me toca resolver se confirman o rechazan desde la fila.
 */
export function SettlementsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const members = useMembers(household.id, { includeInactive: true });
  const list = useSettlements(household.id);
  const name = (memberId: string) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? t("expenses.detail.unknownMember");
  const sentence = useSettlementSentence(household.member.id, name);
  const settlements = (list.data?.pages ?? []).flatMap((page) => page.items);

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-settlements">
      <h1 className="text-xl font-bold">{t("expenses.settlements.history")}</h1>
      <ExpensesTabs household={household} />
      {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {list.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.settlements.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void list.refetch()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {list.isSuccess && settlements.length === 0 ? (
        <p className="text-sm text-muted" data-testid="settlements-empty">
          {t("expenses.settlements.empty")}
        </p>
      ) : null}
      <ul className="flex flex-col gap-2" data-testid="settlements-list">
        {settlements.map((settlement) => (
          <SettlementRow key={settlement.id} householdId={household.id} settlement={settlement} sentence={sentence(settlement)}>
            <ProposedHint settlement={settlement} meId={household.member.id} name={name} />
            <SettlementActions householdId={household.id} settlement={settlement} only={["confirm", "reject"]} />
          </SettlementRow>
        ))}
      </ul>
      {list.hasNextPage ? (
        <Button variant="secondary" className="self-center" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          {t("expenses.home.more")}
        </Button>
      ) : null}
    </div>
  );
}
