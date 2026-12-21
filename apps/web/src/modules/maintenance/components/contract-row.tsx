import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { CONTRACT_ICONS } from "@fogarr/module-maintenance/domain/contracts";
import { CONSUMPTION_UNITS, MAINTENANCE_BILLING_PERIODS, MAINTENANCE_CONTRACT_KINDS, type ContractSummary, type MaintenanceContractKind } from "@fogarr/module-maintenance/domain/types";
import { Icon } from "@/ui";
import { Badge, useFormat } from "./shared";
import { useEnumLabel } from "./task-text";

export const contractIcon = (kind: string): string => CONTRACT_ICONS[kind as MaintenanceContractKind] ?? CONTRACT_ICONS.OTHER;

/** «kWh», «m³»; una unidad que esta web no conoce se enseña tal cual. */
export function useUnitLabel(): (unit: string | null) => string {
  const t = useTranslations();
  return (unit) => ((CONSUMPTION_UNITS as readonly (string | null)[]).includes(unit) ? t(`maintenance.consumptionUnit.${unit}`) : (unit ?? ""));
}

/** «245,5 kWh». */
export function useConsumptionText(): (milli: number, unit: string | null) => string {
  const { locale } = useFormat();
  const unitLabel = useUnitLabel();
  return (milli, unit) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(milli / 1_000)} ${unitLabel(unit)}`.trim();
}

/** Cuándo se renueva y hasta cuándo se puede cancelar (RF-MAN-46 b). */
export function RenewalText({ contract, today }: { contract: Pick<ContractSummary, "status" | "renewalDate" | "cancelBy" | "autoRenews" | "endedOn">; today: PlainDate }) {
  const t = useTranslations();
  const { date } = useFormat();
  const { renewalDate, cancelBy } = contract;
  if (contract.status === "ENDED") return <p className="text-sm text-muted">{contract.endedOn ? t("maintenance.contracts.endedOn", { date: date(contract.endedOn) }) : t("maintenance.contractStatus.ENDED")}</p>;
  if (!renewalDate) return <p className="text-sm text-muted">{t("maintenance.contracts.noRenewal")}</p>;
  const key = renewalDate < today ? "past" : contract.autoRenews ? "renewsOn" : "endsOn";
  return (
    <div className="flex flex-col text-sm">
      <p className={key === "past" ? "text-danger" : ""}>{t(`maintenance.contracts.${key}`, { date: date(renewalDate) })}</p>
      {/* Con el plazo pasado ya no hay nada que decidir con él. */}
      {cancelBy && cancelBy !== renewalDate && renewalDate >= today ? <p className="text-muted">{t(cancelBy < today ? "maintenance.contracts.cancelByPast" : "maintenance.contracts.cancelBy", { date: date(cancelBy) })}</p> : null}
    </div>
  );
}

/** Un contrato en una lista (RF-MAN-46 e). */
export function ContractRow({ householdId, contract, today, showProperty = false }: { householdId: string; contract: ContractSummary; today: PlainDate; showProperty?: boolean }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { money } = useFormat();
  return (
    <li className="flex items-start gap-3 rounded-card border border-border bg-surface p-3" data-contract={contract.name} data-testid="contract-item">
      <Icon name={contractIcon(contract.kind)} className="mt-0.5 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          <Link to="/h/$householdId/maintenance/contracts/$contractId" params={{ householdId, contractId: contract.id }} className="min-w-0 break-words hover:underline">
            {contract.name}
          </Link>
          {contract.expiresSoon ? (
            <Badge tone="primary" data-testid="contract-soon">
              {t("maintenance.contracts.soon")}
            </Badge>
          ) : null}
        </p>
        <RenewalText contract={contract} today={today} />
        <p className="text-sm break-words text-muted">
          {[
            label("contractKind", contract.kind, MAINTENANCE_CONTRACT_KINDS),
            contract.contact?.name,
            contract.amountCents === null ? null : [money(contract.amountCents, contract.currency), contract.billingPeriod ? label("billingPeriod", contract.billingPeriod, MAINTENANCE_BILLING_PERIODS).toLowerCase() : null].filter(Boolean).join(" "),
            showProperty ? contract.propertyName : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    </li>
  );
}
