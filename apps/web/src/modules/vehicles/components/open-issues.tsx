import { useTranslations } from "use-intl";
import type { VehiclesOverview } from "@fogarr/module-vehicles/domain/types";
import { InternalLink } from "@/core/components";
import { Badge, useEnumLabel } from "./shared";

/** Cuántas averías siguen sin resolver, siempre con texto (RF-VEH-18 b). */
export function OpenIssuesBadge({ count }: { count: number }) {
  const t = useTranslations();
  if (count === 0) return null;
  return (
    <Badge tone="danger" data-testid="open-issues-badge">
      {t("vehicles.garage.openIssues", { count })}
    </Badge>
  );
}

export type OpenIssue = Pick<VehiclesOverview["openIssues"][number], "id" | "title" | "severity" | "status" | "path"> & { vehicleName?: string };

/** Averías sin resolver, de la más grave a la menos; `vehicleName`, en las listas que mezclan vehículos. */
export function OpenIssueList({ householdId, issues, testId }: { householdId: string; issues: readonly OpenIssue[]; testId: string }) {
  const label = useEnumLabel();
  return (
    <ul className="flex flex-col gap-3" data-testid={testId}>
      {issues.map((issue) => {
        const serious = issue.severity === "HIGH" || issue.severity === "IMMOBILIZED";
        return (
          <li key={issue.id} className="flex items-start gap-3" data-testid="open-issue">
            <div className="min-w-0 flex-1">
              <InternalLink href={`/h/${householdId}${issue.path}`} className="text-sm font-medium break-words hover:underline">
                {issue.vehicleName ? `${issue.title} · ${issue.vehicleName}` : issue.title}
              </InternalLink>
              <p className="text-sm text-muted">{label("issueStatus", issue.status)}</p>
            </div>
            <Badge tone={serious ? "danger" : "muted"}>{label("issueSeverity", issue.severity)}</Badge>
          </li>
        );
      })}
    </ul>
  );
}
