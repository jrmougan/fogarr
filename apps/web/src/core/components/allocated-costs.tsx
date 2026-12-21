import { useLocale, useTranslations } from "use-intl";
import { useCosts, useMembers, type CostSubject } from "@fogarr/core/client";
import { formatPlainDate } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";
import { errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { CostBadge } from "./cost-badge";

export interface AllocatedCostsProps {
  household: HouseholdView;
  /** La entidad del módulo (un elemento, un vehículo, una mascota…). */
  subject: CostSubject;
}

/**
 * «Gastos imputados» a una entidad desde Gastos (RF-NUC-174), con su total. Lo pinta la ficha de
 * cada módulo, solo a quien puede ver sus costes. Sin ninguno, nada. Se cambian o se quitan
 * en su gasto, y desaparecen de aquí si se borra.
 */
export function AllocatedCosts({ household, subject }: AllocatedCostsProps) {
  const t = useTranslations();
  const locale = useLocale();
  const costs = useCosts(household.id, subject, { sourceModule: "expenses" });
  const members = useMembers(household.id, { includeInactive: true });
  const items = costs.data?.pages.flatMap((page) => page.items) ?? [];
  const first = items[0];
  if (!first && !costs.isError) return null;
  const memberName = (memberId: string) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? (members.isSuccess ? t("core.reminders.formerMember") : "…");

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
    </Card>
  );
}
