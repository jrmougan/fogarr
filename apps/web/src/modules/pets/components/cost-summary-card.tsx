import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { usePetsCostSummary } from "@fogarr/module-pets/client/use-cost-summary";
import type { CostSummary } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField } from "@/ui";
import { ShareBar } from "./costs-tab";
import { linkClass, Loaded, useFormat } from "./shared";

const PERIODS = ["yearToDate", "last12Months", "total"] as const;
type Period = (typeof PERIODS)[number];

/** Los mismos periodos que la ficha: el año en curso, los últimos 12 meses y desde siempre. */
function rangeOf(period: Period, today: PlainDate): { from?: string; to?: string } {
  if (period === "yearToDate") return { from: `${today.slice(0, 4)}-01-01`, to: today };
  if (period === "last12Months") return { from: addToPlainDate(addToPlainDate(today, { years: -1 }), { days: 1 }), to: today };
  return {};
}

function Rows({ household, data }: { household: HouseholdView; data: CostSummary }) {
  const t = useTranslations();
  const { money } = useFormat(household);
  // Nada se prorratea: lo compartido y lo de registros ya borrados van aparte (RF-MAS-114).
  const rest = ([["shared", data.sharedCents], ["other", data.otherCents]] as const).filter(([, cents]) => cents > 0);
  if (data.totalCents === 0) return <p className="text-sm text-muted">{t("pets.costSummary.empty")}</p>;
  return (
    <>
      <p className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm text-muted">{t("pets.costSummary.total")}</span>
        <span className="font-semibold tabular-nums" data-testid="cost-summary-total">
          {money(data.totalCents, data.currency)}
        </span>
      </p>
      <ul className="flex flex-col gap-3">
        {data.pets.map((pet) => (
          <li key={pet.petId} className="flex flex-col text-sm" data-testid="cost-summary-pet">
            <span className="flex items-center justify-between gap-3">
              <Link to="/h/$householdId/pets/$petId" params={{ householdId: household.id, petId: pet.petId }} search={{ tab: "costs" }} className={`inline-flex min-h-11 min-w-0 items-center break-words ${linkClass}`}>
                {pet.petName}
              </Link>
              <span className="tabular-nums">{money(pet.amountCents, data.currency)}</span>
            </span>
            <ShareBar ratio={pet.amountCents / data.totalCents} />
          </li>
        ))}
        {rest.map(([key, cents]) => (
          <li key={key} className="flex flex-col gap-1 text-sm" data-testid={`cost-summary-${key}`}>
            <span className="flex items-center justify-between gap-3">
              <span>
                {t(`pets.costSummary.${key}`)}
                <span className="block text-muted">{t(`pets.costSummary.${key}Hint`)}</span>
              </span>
              <span className="tabular-nums">{money(cents, data.currency)}</span>
            </span>
            <ShareBar ratio={cents / data.totalCents} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** Resumen de gasto del módulo (RF-MAS-114). Lo pinta quien puede ver los costes. */
export function CostSummaryCard({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const [period, setPeriod] = useState<Period>("yearToDate");
  const summary = usePetsCostSummary(household.id, rangeOf(period, today));
  return (
    <section data-testid="cost-summary">
      <Card title={t("pets.costSummary.title")}>
        <SelectField label={t("pets.costSummary.period")} value={period} options={PERIODS.map((value) => ({ value, label: t(`pets.costs.${value}`) }))} onChange={(event) => setPeriod(PERIODS.find((value) => value === event.target.value) ?? "yearToDate")} />
        <Loaded query={summary}>{(data) => <Rows household={household} data={data} />}</Loaded>
      </Card>
    </section>
  );
}
