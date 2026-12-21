import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { InsurancePolicy } from "@fogarr/module-vehicles/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { useDeltaText } from "./policy-form";
import { Badge, useCurrency, useEnumLabel, useFormat } from "./shared";

export function PolicyStateBadge({ household, policy }: { household: HouseholdView; policy: Pick<InsurancePolicy, "isCurrent" | "startDate"> }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const state = policy.isCurrent ? "current" : policy.startDate > today ? "future" : "ended";
  return (
    <Badge tone={state === "current" ? "primary" : "muted"} data-testid="policy-state">
      {t(`vehicles.insurance.${state}`)}
    </Badge>
  );
}

/** Una póliza en su lista (RF-VEH-23). */
export function PolicyRow({ household, policy }: { household: HouseholdView; policy: InsurancePolicy }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const currency = useCurrency(household.id);
  const deltaText = useDeltaText(household.id);
  const { date, money } = useFormat();
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="policy-item" data-policy={policy.id}>
      <p className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/h/$householdId/vehicles/$vehicleId/insurance/$policyId" params={{ householdId: household.id, vehicleId: policy.vehicleId, policyId: policy.id }} className="min-w-0 font-medium break-words hover:underline">
          {policy.insurerContact?.name ?? t("vehicles.insurance.noInsurer")}
        </Link>
        <PolicyStateBadge household={household} policy={policy} />
      </p>
      <p className="text-sm text-muted">
        {t("vehicles.insurance.period", { from: date(policy.startDate), to: date(policy.endDate) })} · {label("coverage", policy.coverage)}
      </p>
      {policy.amountCents !== null && currency ? (
        <p className="text-sm">
          <span className="tabular-nums">{money(policy.amountCents, currency)}</span>
          {policy.amountDeltaCents === null ? null : <span className="text-muted"> · {deltaText(policy.amountDeltaCents)}</span>}
        </p>
      ) : null}
    </li>
  );
}
