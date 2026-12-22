import { Link } from "@tanstack/react-router";
import type { OtherCost } from "@fogarr/module-vehicles/domain/types";
import { useCurrency, useEnumLabel, useFormat } from "./shared";

/** Otro coste en su lista (RF-VEH-29). */
export function OtherCostRow({ householdId, record }: { householdId: string; record: OtherCost }) {
  const label = useEnumLabel();
  const currency = useCurrency(householdId);
  const { date, km, money } = useFormat();
  const kind = label("otherCostKind", record.kind);
  // La descripción suele ser el propio tipo: no se repite.
  const details = [kind === record.description ? null : kind, record.odometerKm === null ? null : km(record.odometerKm)].filter(Boolean);
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="other-cost-item" data-cost={record.description}>
      <p className="flex flex-wrap items-baseline justify-between gap-2">
        <Link to="/h/$householdId/vehicles/$vehicleId/other-costs/$otherCostId" params={{ householdId, vehicleId: record.vehicleId, otherCostId: record.id }} className="min-w-0 font-medium break-words hover:underline">
          {record.description}
        </Link>
        {currency ? <span className="tabular-nums">{money(record.amountCents, currency)}</span> : null}
      </p>
      <p className="text-sm break-words text-muted">
        <time dateTime={record.costDate}>{date(record.costDate)}</time>
        {details.length > 0 ? ` · ${details.join(" · ")}` : null}
      </p>
    </li>
  );
}
