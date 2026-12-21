import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { MAINTENANCE_INTERVENTION_KINDS, type Intervention } from "@fogarr/module-maintenance/domain/types";
import { useFormat } from "./shared";
import { useEnumLabel } from "./task-text";

/** Un trabajo hecho en una lista (RF-MAN-40 a). Sin permiso para importes, `costCents` es `null` y no se pinta. */
export function InterventionRow({ householdId, intervention, memberName, showAsset = true, showProperty = false }: { householdId: string; intervention: Intervention; memberName(memberId: string): string; showAsset?: boolean; showProperty?: boolean }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, money } = useFormat();
  const who = intervention.performedByMemberId ? memberName(intervention.performedByMemberId) : (intervention.contact?.name ?? t("maintenance.work.professional"));
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="intervention-item">
      <p className="flex flex-wrap items-baseline justify-between gap-2">
        <Link to="/h/$householdId/maintenance/interventions/$interventionId" params={{ householdId, interventionId: intervention.id }} className="min-w-0 font-medium break-words hover:underline">
          {intervention.title}
        </Link>
        {intervention.costCents === null ? null : <span className="tabular-nums">{money(intervention.costCents, intervention.currency)}</span>}
      </p>
      <p className="text-sm text-muted">
        <time dateTime={intervention.performedOn}>{date(intervention.performedOn)}</time>
        {" · "}
        {[
          label("interventionKind", intervention.kind, MAINTENANCE_INTERVENTION_KINDS),
          who,
          showAsset ? intervention.assetName : null,
          showProperty ? intervention.propertyName : null,
          intervention.attachmentCount > 0 ? t("core.documents.fileCount", { count: intervention.attachmentCount }) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </li>
  );
}
