import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useIssues } from "@fogarr/module-maintenance/client/use-issues";
import { isUnresolvedIssue } from "@fogarr/module-maintenance/domain/issues";
import { ISSUE_LIST_STATUSES, MAINTENANCE_ISSUE_SEVERITIES, MAINTENANCE_ISSUE_STATUSES, type IssueSummary } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Icon, SelectField } from "@/ui";
import { IssueRow } from "../components/issue-row";
import { TabbedPage } from "../components/page";
import { PropertySelector, usePropertyScope } from "../components/property-scope";
import { EmptyState, mayDo, PagedList, useMemberName } from "../components/shared";
import { compact, type IssueSearch } from "./search";

const SEVERITY_GROUPS = [...MAINTENANCE_ISSUE_SEVERITIES].reverse();

/** Las pendientes, por gravedad (de más a menos); las cerradas y las de una gravedad desconocida, aparte. */
export function groupIssues(issues: readonly IssueSummary[]): Array<{ group: string; items: IssueSummary[] }> {
  const groupOf = (issue: IssueSummary): string => (!isUnresolvedIssue(issue.status) ? "closed" : (SEVERITY_GROUPS.find((severity) => severity === issue.severity) ?? "other"));
  return [...SEVERITY_GROUPS, "other", "closed"].map((group) => ({ group, items: issues.filter((issue) => groupOf(issue) === group) })).filter((entry) => entry.items.length > 0);
}

/** Incidencias (`/issues`, RF-MAN-34): las que siguen sin resolver, por gravedad, y filtros. */
export function IssueListPage({ household, search, onSearch }: { household: HouseholdView; search: IssueSearch; onSearch(next: IssueSearch): void }) {
  const t = useTranslations();
  const memberName = useMemberName(household.id);
  const members = useMembers(household.id);
  const set = (patch: { [K in keyof IssueSearch]?: IssueSearch[K] | undefined }) => onSearch(compact({ ...search, ...patch }));
  const scope = usePropertyScope(household, search.propertyId, (propertyId) => set({ propertyId }));
  const status = search.status ?? "UNRESOLVED";
  const list = useIssues(household.id, {
    status,
    ...(scope.propertyId ? { propertyId: scope.propertyId } : {}),
    ...(search.severity ? { severity: search.severity } : {}),
    ...(search.memberId ? { assignedToMemberId: search.memberId } : {}),
  });
  const issues = (list.data?.pages ?? []).flatMap((page) => page.items);
  const filtered = Boolean(search.status || search.severity || search.memberId);
  const groupTitle = (group: string) => (group === "closed" ? t("maintenance.issues.closed") : group === "other" ? t("maintenance.common.other") : t(`maintenance.issueSeverity.${group}`));
  const add = mayDo(household, "maintenance.issue.create") ? (
    <Button asChild>
      <Link to="/h/$householdId/maintenance/issues/new" params={{ householdId: household.id }} search={scope.propertyId ? { propertyId: scope.propertyId } : {}} data-testid="issue-new">
        <Icon name="Plus" />
        {t("maintenance.issues.new")}
      </Link>
    </Button>
  ) : null;
  return (
    <TabbedPage household={household} title={t("maintenance.nav.issues")} action={add} testId="issues-page">
      <PropertySelector scope={scope} />
      <details className="rounded-card border border-border px-3" open={filtered || undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm">{t("maintenance.common.filters")}</summary>
        <div className="grid gap-3 pb-3 sm:grid-cols-3">
          <SelectField
            label={t("maintenance.issues.status")}
            value={status}
            options={[
              { value: "UNRESOLVED", label: t("maintenance.issues.unresolved") },
              ...MAINTENANCE_ISSUE_STATUSES.map((value) => ({ value, label: t(`maintenance.issueStatus.${value}`) })),
              { value: "ALL", label: t("maintenance.common.allProperties") },
            ]}
            onChange={(event) => {
              const next = ISSUE_LIST_STATUSES.find((value) => value === event.target.value);
              set({ status: next === "UNRESOLVED" ? undefined : next });
            }}
          />
          <SelectField
            label={t("maintenance.issues.severity")}
            value={search.severity ?? ""}
            options={[{ value: "", label: t("maintenance.issues.anySeverity") }, ...SEVERITY_GROUPS.map((value) => ({ value, label: t(`maintenance.issueSeverity.${value}`) }))]}
            onChange={(event) => set({ severity: MAINTENANCE_ISSUE_SEVERITIES.find((value) => value === event.target.value) })}
          />
          <SelectField
            label={t("maintenance.issues.assignedTo")}
            value={search.memberId ?? ""}
            options={[{ value: "", label: t("maintenance.common.anyone") }, ...(members.data?.items ?? []).map((member) => ({ value: member.id, label: member.displayName }))]}
            onChange={(event) => set({ memberId: event.target.value })}
          />
        </div>
      </details>
      <PagedList query={list} isEmpty={issues.length === 0} empty={<EmptyState text={t(filtered ? "maintenance.issues.noMatch" : "maintenance.issues.empty")} testId="issues-empty" />}>
        {groupIssues(issues).map(({ group, items }) => (
          <section key={group} className="flex flex-col gap-2" data-testid={`issues-${group}`}>
            <h2 className="text-base font-semibold">{groupTitle(group)}</h2>
            <ul className="flex flex-col gap-2">
              {items.map((issue) => (
                <IssueRow key={issue.id} household={household} issue={issue} memberName={memberName} showProperty={scope.several} />
              ))}
            </ul>
          </section>
        ))}
      </PagedList>
    </TabbedPage>
  );
}
