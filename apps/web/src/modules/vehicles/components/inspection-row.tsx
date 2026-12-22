import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { isFavorable } from "@fogarr/module-vehicles/domain/obligations";
import type { Inspection } from "@fogarr/module-vehicles/domain/types";
import { Badge, useCurrency, useEnumLabel, useFormat } from "./shared";

export function ResultBadge({ result }: { result: string }) {
  const label = useEnumLabel();
  return (
    <Badge tone={isFavorable(result) ? "muted" : "danger"} data-testid="inspection-result">
      {label("inspectionResult", result)}
    </Badge>
  );
}

/** Una inspección en su lista (RF-VEH-21). */
export function InspectionRow({ householdId, inspection }: { householdId: string; inspection: Inspection }) {
  const t = useTranslations();
  const currency = useCurrency(householdId);
  const { date, km, money } = useFormat();
  const details = [
    inspection.validUntilDate ? t("vehicles.inspections.validUntil", { date: date(inspection.validUntilDate) }) : null,
    inspection.isPendingRecheck && inspection.recheckByDate ? t("vehicles.inspections.recheckBy", { date: date(inspection.recheckByDate) }) : null,
    inspection.stationContact?.name,
    inspection.odometerKm === null ? null : km(inspection.odometerKm),
  ].filter(Boolean);
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="inspection-item">
      <p className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/h/$householdId/vehicles/$vehicleId/inspections/$inspectionId" params={{ householdId, vehicleId: inspection.vehicleId, inspectionId: inspection.id }} className="font-medium hover:underline">
          <time dateTime={inspection.inspectionDate}>{date(inspection.inspectionDate)}</time>
        </Link>
        <ResultBadge result={inspection.result} />
      </p>
      <p className="flex flex-wrap justify-between gap-2 text-sm text-muted">
        <span className="min-w-0 break-words">{details.join(" · ")}</span>
        {inspection.amountCents !== null && currency ? <span className="tabular-nums">{money(inspection.amountCents, currency)}</span> : null}
      </p>
    </li>
  );
}

/** Aviso destacado hasta que se registre una favorable posterior (RF-VEH-22 a y b). */
export function RecheckNotice({ inspection }: { inspection: Inspection }) {
  const t = useTranslations();
  const { date } = useFormat();
  return (
    <div role="note" className="flex flex-col gap-1 rounded-card border border-danger p-3 text-sm" data-testid="inspection-recheck">
      <p className="font-semibold text-danger">{t("vehicles.inspections.pendingTitle")}</p>
      <p>{inspection.recheckByDate ? t("vehicles.inspections.recheckBy", { date: date(inspection.recheckByDate) }) : t("vehicles.inspections.recheckNoDate")}</p>
      {inspection.result === "NEGATIVE" ? <p>{t("vehicles.inspections.cannotDrive")}</p> : null}
    </div>
  );
}
