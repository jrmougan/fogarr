import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { ServiceRecord } from "@fogarr/module-vehicles/domain/types";
import { Badge, useCurrency, useEnumLabel, useFormat } from "./shared";

/** Una intervención en una lista (RF-VEH-16 a). */
export function ServiceRecordRow({ householdId, record }: { householdId: string; record: ServiceRecord }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const currency = useCurrency(householdId);
  const { date, km, money } = useFormat();
  const files = record.invoiceAttachmentIds.length + record.photoAttachmentIds.length;
  const details = [
    label("serviceKind", record.kind),
    record.odometerKm === null ? null : km(record.odometerKm),
    record.isSelfService ? t("vehicles.records.selfService") : record.workshopContact?.name,
    files > 0 ? t("vehicles.records.attachments", { count: files }) : null,
  ].filter(Boolean);
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="service-record-item" data-record={record.title}>
      <p className="flex flex-wrap items-baseline justify-between gap-2">
        <Link to="/h/$householdId/vehicles/$vehicleId/service-records/$serviceRecordId" params={{ householdId, vehicleId: record.vehicleId, serviceRecordId: record.id }} className="min-w-0 font-medium break-words hover:underline">
          {record.title}
        </Link>
        {record.amountCents !== null && currency ? <span className="tabular-nums">{money(record.amountCents, currency)}</span> : null}
      </p>
      <p className="text-sm break-words text-muted">
        <time dateTime={record.serviceDate}>{date(record.serviceDate)}</time> · {details.join(" · ")}
      </p>
      {record.issue ? <p className="text-sm break-words text-muted">{t("vehicles.issues.fixes", { title: record.issue.title })}</p> : null}
      {record.needsReview ? (
        <p>
          <Badge tone="primary" data-testid="needs-review">
            {t("vehicles.records.needsReview")}
          </Badge>
        </p>
      ) : null}
    </li>
  );
}
