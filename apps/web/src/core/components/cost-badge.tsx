import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { isLinkableCost, useExpenseOffer, useLinkCosts } from "@fogarr/core/client";
import { COST_NOT_LINKED_REASONS, type Cost } from "@fogarr/core/contract";
import { formatMoney } from "@fogarr/core/lib/money";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { errorText } from "@/core/api";
import { Button } from "@/ui";
import { InternalLink } from "./internal-link";

/**
 * Distintivo de un coste guardado (RF-NUC-125): importe, su gasto con «Ajustar reparto» y, si
 * no tiene, «Pasar a Gastos» (RF-NUC-127). Con el aviso de una escritura que no pudo
 * enlazarlo, dice por qué (RF-NUC-129).
 */
export function CostBadge({ householdId, cost }: { householdId: string; cost: Cost }) {
  const t = useTranslations();
  const locale = useLocale();
  const offer = useExpenseOffer(householdId);
  const link = useLinkCosts();
  // Versión del coste que se enlazó desde aquí: quien lo pinta puede no volver a leerlo.
  const [linkedVersion, setLinkedVersion] = useState<string | null>(null);
  const justLinked = cost.status !== "LINKED" && linkedVersion === cost.updatedAt;
  const reasonText = (reason: string) => t(`core.costs.reason.${isKnownValue(COST_NOT_LINKED_REASONS, reason) ? reason : "unknown"}`);
  const failed = link.data?.failed.find((item) => item.costId === cost.id)?.reason;
  const problem = failed ?? cost.warning?.reason;

  function toExpenses(): void {
    const version = cost.updatedAt;
    link.mutate({ householdId, costIds: [cost.id] }, { onSuccess: (result) => setLinkedVersion(result.linked.includes(cost.id) ? version : null) });
  }

  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="cost-badge" data-status={cost.status}>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold tabular-nums" data-testid="cost-amount">
          {formatMoney(cost.amountCents, cost.currency, locale)}
        </span>
        {cost.link ? (
          <>
            <span className="text-muted">{cost.link.splitSummary}</span>
            <InternalLink href={cost.link.href} className="text-primary hover:underline">
              {t("core.costs.seeExpense")}
            </InternalLink>
            {cost.link.editHref ? (
              <InternalLink href={cost.link.editHref} className="text-primary hover:underline">
                {t("core.costs.adjustSplit")}
              </InternalLink>
            ) : null}
          </>
        ) : null}
      </p>
      {cost.status === "DETACHED" && !justLinked ? <p className="text-muted">{t("core.costs.detached")}</p> : null}
      {justLinked ? <output>{t("core.costs.linked")}</output> : null}
      {link.isError ? (
        <p role="alert" className="text-danger">
          {errorText(link.error) ?? t("core.server.unreachable")}
        </p>
      ) : problem && !justLinked && cost.status !== "LINKED" ? (
        <p role="alert" className="text-danger" data-testid="cost-warning">
          {t("core.costs.notLinked")}. {reasonText(problem)}
        </p>
      ) : null}
      {offer === "offered" && isLinkableCost(cost) && !justLinked ? (
        <Button variant="secondary" className="self-start" onClick={toExpenses} disabled={link.isPending} data-testid="cost-link">
          {t("core.costs.toExpenses")}
        </Button>
      ) : null}
    </div>
  );
}
