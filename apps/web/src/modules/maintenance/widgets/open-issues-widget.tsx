import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useMaintenanceOverview } from "@fogarr/module-maintenance/client/use-overview";
import { MAINTENANCE_ISSUE_SEVERITIES } from "@fogarr/module-maintenance/domain/types";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card } from "@/ui";
import { actionLinkClass } from "../components/shared";

/** Widget «Incidencias abiertas» del panel (RF-MAN-50): cuántas hay sin resolver de cada gravedad. */
export function OpenIssuesWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const overview = useMaintenanceOverview(householdId);
  if (overview.isPending) return <WidgetLoading title={title} />;
  if (overview.isError) return <WidgetError title={title} onRetry={() => void overview.refetch()} />;
  const issues = overview.data.openIssues;
  const counts = [...MAINTENANCE_ISSUE_SEVERITIES]
    .reverse()
    .map((severity) => ({ severity, count: issues?.bySeverity.find((entry) => entry.severity === severity)?.count ?? 0 }))
    .filter((entry) => entry.count > 0);
  return (
    <Card title={title}>
      {!issues || issues.total === 0 ? (
        <p className="text-sm text-muted">{t("maintenance.issues.empty")}</p>
      ) : (
        <ul className="flex flex-col" data-testid="widget-open-issues">
          {counts.map(({ severity, count }) => (
            <li key={severity}>
              <Link to="/h/$householdId/maintenance/issues" params={{ householdId }} search={{ severity }} className="flex min-h-11 items-center justify-between gap-2 text-sm hover:underline">
                <span className={severity === "URGENT" || severity === "HIGH" ? "text-danger" : ""}>{t(`maintenance.issueSeverity.${severity}`)}</span>
                <span className="font-medium tabular-nums">{count}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link to="/h/$householdId/maintenance/issues" params={{ householdId }} className={actionLinkClass}>
        {t("maintenance.issues.seeAll")}
      </Link>
    </Card>
  );
}
