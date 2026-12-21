import { useTranslations } from "use-intl";
import type { AssetSummary } from "@fogarr/module-maintenance/domain/types";
import { Badge, useFormat } from "./shared";

/** «En garantía hasta…», «Vence…» o «Garantía vencida»; sin garantías, nada (RF-MAN-14). */
export function WarrantyBadge({ warranty }: { warranty: AssetSummary["warranty"] }) {
  const t = useTranslations();
  const { date } = useFormat();
  if (!warranty.endDate || !["ACTIVE", "EXPIRING", "EXPIRED"].includes(warranty.status)) return null;
  const tone = warranty.status === "EXPIRING" ? "danger" : warranty.status === "ACTIVE" ? "primary" : "muted";
  return (
    <Badge tone={tone} data-testid="warranty-badge">
      {t(`maintenance.warranties.badge.${warranty.status}`, { date: date(warranty.endDate) })}
    </Badge>
  );
}
