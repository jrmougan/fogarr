import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { Fine } from "@fogarr/module-vehicles/domain/types";
import { Badge, useCurrency, useEnumLabel, useFormat } from "./shared";

export function FineStatusBadge({ status }: { status: string }) {
  const label = useEnumLabel();
  return (
    <Badge tone={status === "PENDING" ? "primary" : "muted"} data-testid="fine-status">
      {label("fineStatus", status)}
    </Badge>
  );
}

/** «50,00 € si se paga hasta el 3 mar 2027»; `null` si no hay pronto pago o ya no vale. */
export function useReducedText(householdId: string, today: string): (fine: Fine) => string | null {
  const t = useTranslations();
  const currency = useCurrency(householdId);
  const { date, money } = useFormat();
  return ({ status, reducedAmountCents, reducedUntilDate }) => {
    if (status !== "PENDING" || reducedUntilDate === null || reducedUntilDate < today || !currency) return null;
    return reducedAmountCents === null ? t("vehicles.fines.reducedUntil", { date: date(reducedUntilDate) }) : t("vehicles.fines.reduced", { amount: money(reducedAmountCents, currency), date: date(reducedUntilDate) });
  };
}

/** Una multa en su lista (RF-VEH-27): pagada, con lo que se pagó. */
export function FineRow({ householdId, fine, today, memberName }: { householdId: string; fine: Fine; today: string; memberName(memberId: string): string }) {
  const currency = useCurrency(householdId);
  const { date, money } = useFormat();
  const reduced = useReducedText(householdId, today)(fine);
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="fine-item" data-fine={fine.description}>
      <p className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/h/$householdId/vehicles/$vehicleId/fines/$fineId" params={{ householdId, vehicleId: fine.vehicleId, fineId: fine.id }} className="min-w-0 font-medium break-words hover:underline">
          {fine.description}
        </Link>
        <FineStatusBadge status={fine.status} />
      </p>
      <p className="flex flex-wrap justify-between gap-2 text-sm text-muted">
        <span className="min-w-0 break-words">
          <time dateTime={fine.offenseDate}>{date(fine.offenseDate)}</time>
          {fine.driverMemberId ? ` · ${memberName(fine.driverMemberId)}` : null}
        </span>
        {currency ? <span className="tabular-nums">{money(fine.amountCents ?? fine.fullAmountCents, currency)}</span> : null}
      </p>
      {reduced ? <p className="text-sm">{reduced}</p> : null}
    </li>
  );
}
