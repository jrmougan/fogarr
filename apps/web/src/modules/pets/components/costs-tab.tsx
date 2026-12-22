import { useTranslations } from "use-intl";
import { useCosts } from "@fogarr/core/client";
import type { Cost } from "@fogarr/core/contract";
import { usePetCosts } from "@fogarr/module-pets/client/use-pets";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import { AllocatedCosts, InternalLink } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { ServicesSection } from "./services-section";
import { EmptyState, Loaded, mayWrite, PagedList, useEnumLabel, useFormat } from "./shared";

/** Proporción de un origen, decorativa: el importe va al lado. */
export function ShareBar({ ratio }: { ratio: number }) {
  return (
    <svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" className="h-1.5 w-full">
      <rect x={0} y={0} width={100} height={4} className="fill-border" />
      <rect x={0} y={0} width={Math.max(0, Math.min(1, ratio || 0)) * 100} height={4} className="fill-chart-1" />
    </svg>
  );
}

function CostRow({ household, cost }: { household: HouseholdView; cost: Cost }) {
  const t = useTranslations();
  const { date, money } = useFormat(household);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 border-t border-border text-sm first:border-t-0" data-testid="pet-cost">
      <InternalLink href={`/h/${household.id}/pets/go/${cost.source.entityType}/${cost.source.entityId}`} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center py-1 hover:underline">
        <span className="break-words">{cost.description}</span>
        <time dateTime={cost.date} className="text-xs text-muted">
          {date(cost.date)}
        </time>
      </InternalLink>
      <span className="text-right tabular-nums">
        {money(cost.amountCents, cost.currency)}
        {cost.status === "LINKED" ? <span className="block text-xs text-muted">{t("pets.costs.inExpenses")}</span> : null}
      </span>
    </li>
  );
}

/** Pestaña «Costes» (RF-MAS-112 y 113): los totales y el desglose son los del servidor. `record`: el servicio abierto. */
export function CostsTab({ household, pet, record, onRecord }: { household: HouseholdView; pet: PetDetail; record?: string | undefined; onRecord(recordId: string | undefined): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { money } = useFormat(household);
  const subject = { moduleId: "pets", entityType: "pet", entityId: pet.id } as const;
  const totals = usePetCosts(household.id, pet.id);
  const list = useCosts(household.id, subject, { sourceModule: "pets" });
  const items = (list.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <div className="flex flex-col gap-4" data-testid="costs-tab">
      <Loaded query={totals}>
        {(data) => (
          <>
            <Card>
              <dl className="flex flex-col gap-2">
                {(
                  [
                    ["yearToDate", data.yearToDateCents],
                    ["last12Months", data.last12MonthsCents],
                    ["total", data.totalCents],
                  ] as const
                ).map(([key, cents]) => (
                  <div key={key} className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-sm text-muted">{t(`pets.costs.${key}`)}</dt>
                    <dd className="font-semibold tabular-nums" data-testid={`costs-${key}`}>
                      {money(cents, data.currency)}
                    </dd>
                  </div>
                ))}
              </dl>
            </Card>
            {data.byOrigin.length > 0 ? (
              <Card title={t("pets.costs.byOrigin")}>
                <ul className="flex flex-col gap-3">
                  {data.byOrigin.map(({ origin, amountCents }) => (
                    <li key={origin} className="flex flex-col gap-1 text-sm" data-testid="costs-origin" data-origin={origin}>
                      <span className="flex justify-between gap-3">
                        <span>{label("costOrigin", origin)}</span>
                        <span className="tabular-nums">{money(amountCents, data.currency)}</span>
                      </span>
                      <ShareBar ratio={amountCents / data.totalCents} />
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
          </>
        )}
      </Loaded>
      <ServicesSection household={household} owner={{ petId: pet.id }} canAdd={mayWrite(household, pet, "pets.supply.manage")} record={record} onRecord={onRecord} />
      <AllocatedCosts household={household} subject={subject} />
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("pets.costs.records")}</h2>
        <PagedList query={list} isEmpty={items.length === 0} empty={<EmptyState text={t("pets.costs.empty")} testId="costs-empty" />}>
          <Card>
            <ul>
              {items.map((cost) => (
                <CostRow key={cost.id} household={household} cost={cost} />
              ))}
            </ul>
          </Card>
        </PagedList>
      </section>
    </div>
  );
}
