import { Link } from "@tanstack/react-router";
import { useFormatter, useTranslations } from "use-intl";
import { MAINTENANCE_ISSUE_SEVERITIES, MAINTENANCE_ISSUE_STATUSES, type IssueSummary } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { Badge } from "./shared";
import { useEnumLabel } from "./task-text";

/** La gravedad, escrita y no solo en color. */
export function SeverityBadge({ severity }: { severity: string }) {
  const label = useEnumLabel();
  return (
    <Badge tone={severity === "URGENT" || severity === "HIGH" ? "danger" : "muted"} data-testid="issue-severity">
      {label("issueSeverity", severity, MAINTENANCE_ISSUE_SEVERITIES)}
    </Badge>
  );
}

/** Fecha y hora de un instante, en la zona del hogar. */
export function useInstantText(timeZone: string): (instant: string) => string {
  const format = useFormatter();
  return (instant) => format.dateTime(new Date(instant), { dateStyle: "medium", timeStyle: "short", timeZone });
}

/** «En espera: una pieza», «Abierta»… */
export function useIssueStatusText(): (issue: Pick<IssueSummary, "status" | "waitingFor">) => string {
  const label = useEnumLabel();
  return ({ status, waitingFor }) => [label("issueStatus", status, MAINTENANCE_ISSUE_STATUSES), status === "WAITING" ? waitingFor : null].filter(Boolean).join(": ");
}

/** Una incidencia en una lista (RF-MAN-34). */
export function IssueRow({ household, issue, memberName, showAsset = true, showProperty = false }: { household: HouseholdView; issue: IssueSummary; memberName(memberId: string): string; showAsset?: boolean; showProperty?: boolean }) {
  const t = useTranslations();
  const statusText = useIssueStatusText();
  const instant = useInstantText(household.timezone);
  const format = useFormatter();
  const place = [showAsset ? issue.assetName : null, issue.roomName, showProperty ? issue.propertyName : null].filter(Boolean).join(" · ");
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-issue={issue.title} data-testid="issue-item">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        <Link to="/h/$householdId/maintenance/issues/$issueId" params={{ householdId: household.id, issueId: issue.id }} className="min-w-0 break-words hover:underline">
          {issue.title}
        </Link>
        <SeverityBadge severity={issue.severity} />
      </p>
      {place ? <p className="text-sm break-words text-muted">{place}</p> : null}
      <p className="text-sm break-words text-muted">
        {[
          statusText(issue),
          t("maintenance.issues.reportedOn", { date: format.dateTime(new Date(issue.createdAt), { dateStyle: "medium", timeZone: household.timezone }) }),
          issue.assignedToMemberId ? memberName(issue.assignedToMemberId) : null,
          issue.contact?.name,
          issue.commentCount > 0 ? t("maintenance.issues.commentCount", { count: issue.commentCount }) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {issue.appointmentAt ? <p className="text-sm">{t("maintenance.issues.appointmentOn", { date: instant(issue.appointmentAt) })}</p> : null}
    </li>
  );
}
