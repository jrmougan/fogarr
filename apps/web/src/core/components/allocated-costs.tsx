import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useCosts, useDeallocateExpense, useMembers, type CostSubject } from "@fogarr/core/client";
import type { Cost } from "@fogarr/core/contract";
import { formatPlainDate } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";
import { errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";
import { CostBadge } from "./cost-badge";

export interface AllocatedCostsProps {
  household: HouseholdView;
  /** La entidad del módulo (un elemento, un vehículo, una mascota…). */
  subject: CostSubject;
  /** Puede registrar costes en ella: ofrece quitar los que se quedaron sin gasto. */
  canManage: boolean;
}

/**
 * «Gastos imputados» a una entidad desde Gastos (RF-NUC-174), con su total. Lo pinta la ficha de
 * cada módulo, solo a quien puede ver sus costes. Sin ninguno, nada. Los que tienen gasto se
 * cambian o se quitan en él; aquí solo se quitan los de un gasto borrado.
 */
export function AllocatedCosts({ household, subject, canManage }: AllocatedCostsProps) {
  const t = useTranslations();
  const locale = useLocale();
  const costs = useCosts(household.id, subject, { sourceModule: "expenses" });
  const members = useMembers(household.id, { includeInactive: true });
  const remove = useDeallocateExpense();
  const [removing, setRemoving] = useState<Cost | null>(null);
  const items = costs.data?.pages.flatMap((page) => page.items) ?? [];
  const first = items[0];
  if (!first && !costs.isError) return null;
  const memberName = (memberId: string) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? (members.isSuccess ? t("core.reminders.formerMember") : "…");

  function close(): void {
    setRemoving(null);
    remove.reset();
  }

  return (
    <Card>
      <section className="flex flex-col gap-3" data-testid="allocated-costs">
        <header className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold">{t("core.costs.allocated.title")}</h2>
          {first ? (
            <p className="tabular-nums" data-testid="allocated-total">
              {formatMoney(costs.data?.pages[0]?.summary.totalCents ?? 0, first.currency, locale)}
            </p>
          ) : null}
        </header>
        <ul className="flex flex-col gap-3">
          {items.map((cost) => (
            <li key={cost.id} className="flex flex-col gap-1 border-t border-border pt-3" data-testid="allocated-cost">
              <p className="text-sm font-medium break-words">{cost.description}</p>
              <p className="text-sm text-muted">{[formatPlainDate(cost.date, locale), cost.paidByMemberId ? memberName(cost.paidByMemberId) : null].filter(Boolean).join(" · ")}</p>
              <CostBadge householdId={household.id} cost={cost} />
              {canManage && cost.status === "DETACHED" ? (
                <Button variant="ghost" className="self-start" onClick={() => setRemoving(cost)} aria-label={t("core.costs.allocated.removeOf", { description: cost.description })} data-testid="allocated-remove">
                  {t("core.costs.allocated.remove")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {costs.isError ? (
          <>
            <p role="alert" className="text-sm text-danger">
              {errorText(costs.error) ?? t("core.server.unreachable")}
            </p>
            <Button variant="secondary" className="self-start" onClick={() => void costs.refetch()}>
              {t("common.retry")}
            </Button>
          </>
        ) : null}
        {costs.hasNextPage ? (
          <Button variant="secondary" className="self-center" onClick={() => void costs.fetchNextPage()} disabled={costs.isFetchingNextPage}>
            {t("core.costs.allocated.more")}
          </Button>
        ) : null}
      </section>
      <ConfirmDialog
        open={removing !== null}
        title={t("core.costs.allocated.removeTitle")}
        confirmLabel={t("core.costs.allocated.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => {
          if (removing) remove.mutate({ householdId: household.id, expenseId: removing.source.entityId, expectedSubject: subject }, { onSuccess: close });
        }}
      >
        <p>{t("core.costs.allocated.removeBody", { description: removing?.description ?? "" })}</p>
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {errorText(remove.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
      </ConfirmDialog>
    </Card>
  );
}
