import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { isOpenIssue } from "@fogarr/module-vehicles/domain/enums";
import type { Issue } from "@fogarr/module-vehicles/domain/types";
import { Badge, useEnumLabel, useFormat } from "./shared";

/** La gravedad y el estado, escritos y no solo en color. */
export function IssueBadges({ issue }: { issue: Pick<Issue, "severity" | "status"> }) {
  const label = useEnumLabel();
  const open = isOpenIssue(issue.status);
  return (
    <span className="flex flex-wrap gap-2">
      <Badge tone={open && (issue.severity === "HIGH" || issue.severity === "IMMOBILIZED") ? "danger" : "muted"} data-testid="issue-severity">
        {label("issueSeverity", issue.severity)}
      </Badge>
      <Badge tone={open ? "primary" : "muted"} data-testid="issue-status">
        {label("issueStatus", issue.status)}
      </Badge>
    </span>
  );
}

/** Una avería en una lista (RF-VEH-18). */
export function IssueRow({ householdId, issue }: { householdId: string; issue: Issue }) {
  const t = useTranslations();
  const { date, km } = useFormat();
  const details = [issue.odometerKm === null ? null : km(issue.odometerKm), issue.resolvedDate ? t("vehicles.issues.resolvedOn", { date: date(issue.resolvedDate) }) : null].filter(Boolean);
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="issue-item" data-issue={issue.title}>
      <p className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/h/$householdId/vehicles/$vehicleId/issues/$issueId" params={{ householdId, vehicleId: issue.vehicleId, issueId: issue.id }} className="min-w-0 font-medium break-words hover:underline">
          {issue.title}
        </Link>
        <IssueBadges issue={issue} />
      </p>
      <p className="text-sm break-words text-muted">
        <time dateTime={issue.occurredDate}>{date(issue.occurredDate)}</time>
        {details.length > 0 ? ` · ${details.join(" · ")}` : null}
      </p>
    </li>
  );
}
