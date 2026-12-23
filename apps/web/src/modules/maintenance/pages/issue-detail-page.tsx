import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useInvalidateMaintenance } from "@fogarr/module-maintenance/client/use-invalidate";
import { useIssue, useRemoveIssue, useResolveIssue, useSetIssueStatus, useUpdateIssue } from "@fogarr/module-maintenance/client/use-issues";
import { isUnresolvedIssue } from "@fogarr/module-maintenance/domain/issues";
import { MAINTENANCE_ISSUE_STATUSES, type Issue, type MaintenanceIssueStatus } from "@fogarr/module-maintenance/domain/types";
import { errorStatus } from "@/core/api";
import { ActivityTimeline } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, TextField } from "@/ui";
import { LinkedFiles } from "../components/files";
import { InterventionRow } from "../components/intervention-row";
import { CommentsSection, ProfessionalSection } from "../components/issue-sections";
import { SeverityBadge, useIssueStatusText } from "../components/issue-row";
import { ChildPage } from "../components/page";
import { ResolveIssueDialog } from "../components/resolve-issue-dialog";
import { actionLinkClass, Badge, DataRow, ErrorNote, linkClass, Loaded, mayDo, useFormat, useMemberName } from "../components/shared";

type DirectStatus = Exclude<MaintenanceIssueStatus, "RESOLVED">;

function IssueDetail({ household, issue, onRemoved }: { household: HouseholdView; issue: Issue; onRemoved(): void }) {
  const t = useTranslations();
  const format = useFormatter();
  const { date, money } = useFormat();
  const memberName = useMemberName(household.id);
  const statusText = useIssueStatusText();
  const invalidate = useInvalidateMaintenance();
  const setStatus = useSetIssueStatus();
  const resolve = useResolveIssue();
  const update = useUpdateIssue();
  const remove = useRemoveIssue();
  const [dialog, setDialog] = useState<"wait" | "resolve" | "discard" | "remove" | null>(null);
  const [waitingFor, setWaitingFor] = useState("");
  const target = { householdId: household.id, issueId: issue.id };
  const params = { householdId: household.id };
  const entity = { refModule: "maintenance", refType: "issue", refId: issue.id } as const;
  const open = isUnresolvedIssue(issue.status);
  const editable = issue.canUpdate && household.status !== "ARCHIVED";
  // Los que admite el servidor para ESTE miembro; uno que esta web no conoce no se ofrece.
  const allowed = household.status === "ARCHIVED" ? [] : MAINTENANCE_ISSUE_STATUSES.filter((status) => issue.allowedStatuses.includes(status));

  // Otra persona la cambió mientras se miraba: lo que se ve ya no vale.
  const onError = (error: unknown) => {
    if (errorStatus(error) === 409 || errorStatus(error) === 404) void invalidate();
  };
  const close = () => {
    setDialog(null);
    setStatus.reset();
    resolve.reset();
    remove.reset();
  };
  const change = (status: DirectStatus, extra: { waitingFor?: string } = {}) => setStatus.mutate({ ...target, status, ...extra }, { onSuccess: () => setDialog(null), onError });
  function start(status: MaintenanceIssueStatus): void {
    close();
    if (status === "RESOLVED") setDialog("resolve");
    else if (status === "DISCARDED") setDialog("discard");
    else if (status === "WAITING") {
      setWaitingFor("");
      setDialog("wait");
    } else change(status);
  }
  const actionLabel = (status: MaintenanceIssueStatus) => t(`maintenance.issues.action.${status === "OPEN" && !open ? "REOPEN" : status}`);
  // El aviso de que el coste no pudo ir a Gastos solo viene en la respuesta.
  const notLinked = resolve.data?.intervention?.cost?.warning;

  return (
    <>
      <header className="flex flex-col gap-2">
        <h1 className="text-xl font-bold break-words">{issue.title}</h1>
        <p className="flex flex-wrap gap-2">
          <SeverityBadge severity={issue.severity} />
          <Badge tone={open ? "primary" : "muted"} data-testid="issue-status">
            {statusText(issue)}
          </Badge>
          {issue.isUnderWarranty ? <Badge>{t("maintenance.issues.underWarranty")}</Badge> : null}
        </p>
      </header>
      {allowed.length > 0 ? (
        <div className="flex flex-wrap gap-2" data-testid="issue-actions">
          {/* «Resolver», primero: es a lo que se viene. */}
          {[...allowed].sort((a, b) => Number(b === "RESOLVED") - Number(a === "RESOLVED")).map((status) => (
            <Button key={status} variant={status === "RESOLVED" ? "primary" : "secondary"} disabled={setStatus.isPending} onClick={() => start(status)} data-testid={`issue-to-${status}`}>
              {actionLabel(status)}
            </Button>
          ))}
        </div>
      ) : null}
      {dialog === null ? <ErrorNote error={setStatus.error} /> : null}
      <output className="text-sm">{notLinked ? `${t("core.costs.notLinked")}.` : null}</output>
      <div className="flex flex-wrap gap-x-4">
        {open && mayDo(household, "maintenance.intervention.create") ? (
          <Link to="/h/$householdId/maintenance/interventions/new" params={params} search={{ issueId: issue.id }} className={actionLinkClass} data-testid="issue-visit">
            {t("maintenance.issues.recordVisit")}
          </Link>
        ) : null}
        {issue.status === "RESOLVED" && mayDo(household, "maintenance.task.create") ? (
          <Link to="/h/$householdId/maintenance/tasks/new" params={params} search={{ issueId: issue.id }} className={actionLinkClass} data-testid="issue-to-task">
            {t("maintenance.issues.toTask")}
          </Link>
        ) : null}
      </div>
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("maintenance.issues.description")}>{issue.description}</DataRow>
          <DataRow label={t("maintenance.common.asset")}>
            {issue.assetId && issue.assetName ? (
              <Link to="/h/$householdId/maintenance/assets/$assetId" params={{ ...params, assetId: issue.assetId }} className={linkClass}>
                {issue.assetName}
              </Link>
            ) : null}
          </DataRow>
          <DataRow label={t("maintenance.common.room")}>{issue.roomName}</DataRow>
          <DataRow label={t("maintenance.common.property")}>{issue.propertyName}</DataRow>
          <DataRow label={t("maintenance.issues.reportedBy")}>
            {[issue.reportedByMemberId ? memberName(issue.reportedByMemberId) : null, format.dateTime(new Date(issue.createdAt), { dateStyle: "medium", timeZone: household.timezone })].filter(Boolean).join(" · ")}
          </DataRow>
          <DataRow label={t("maintenance.issues.assignedTo")}>{issue.assignedToMemberId ? memberName(issue.assignedToMemberId) : null}</DataRow>
          <DataRow label={t("maintenance.issues.estimate")}>{issue.estimatedCostCents === null ? null : money(issue.estimatedCostCents, issue.currency)}</DataRow>
          <DataRow label={t("maintenance.issues.resolvedOn")}>{issue.resolvedOn ? date(issue.resolvedOn) : null}</DataRow>
          <DataRow label={t("maintenance.issues.resolution")}>{issue.resolution}</DataRow>
        </dl>
      </Card>
      <ProfessionalSection household={household} issue={issue} />
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("maintenance.issues.files")}</h2>
        <LinkedFiles household={household} entity={entity} fileRole="photo" accept="image" label={t("maintenance.files.addPhoto")} writable={editable} onAdd={(photoAttachmentIds) => update.mutateAsync({ ...target, photoAttachmentIds })} />
        <LinkedFiles household={household} entity={entity} fileRole="document" label={t("maintenance.issues.addQuote")} writable={editable} onAdd={(documentAttachmentIds) => update.mutateAsync({ ...target, documentAttachmentIds })} />
        <ErrorNote error={update.error} />
      </section>
      {issue.interventions.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="issue-interventions">
          <h2 className="text-base font-semibold">{t("maintenance.issues.visits")}</h2>
          <ul className="flex flex-col gap-2">
            {issue.interventions.map((intervention) => (
              <InterventionRow key={intervention.id} householdId={household.id} intervention={intervention} memberName={memberName} showAsset={false} />
            ))}
          </ul>
        </section>
      ) : null}
      <CommentsSection household={household} issue={issue} memberName={memberName} />
      <ActivityTimeline household={household} entity={{ moduleId: "maintenance", entityType: "issue", entityId: issue.id }} />
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {editable ? (
          <Link to="/h/$householdId/maintenance/issues/$issueId/edit" params={{ ...params, issueId: issue.id }} className={actionLinkClass} data-testid="issue-edit">
            {t("maintenance.common.edit")}
          </Link>
        ) : null}
        {mayDo(household, "maintenance.issue.delete") ? (
          <Button variant="danger" onClick={() => setDialog("remove")} data-testid="issue-remove">
            {t("maintenance.common.remove")}
          </Button>
        ) : null}
      </footer>
      {dialog === "resolve" ? <ResolveIssueDialog household={household} issue={issue} pending={resolve.isPending} error={resolve.error} onCancel={close} onConfirm={(input) => resolve.mutate({ ...target, ...input }, { onSuccess: () => setDialog(null), onError })} /> : null}
      <ConfirmDialog
        open={dialog === "wait"}
        title={t("maintenance.issues.waitTitle")}
        confirmLabel={t("maintenance.issues.action.WAITING")}
        cancelLabel={t("common.cancel")}
        pending={setStatus.isPending}
        onCancel={close}
        onConfirm={() => change("WAITING", waitingFor.trim() ? { waitingFor: waitingFor.trim() } : {})}
      >
        <TextField label={t("maintenance.issues.waitingFor")} hint={t("maintenance.issues.waitingForHint")} value={waitingFor} maxLength={200} onChange={(event) => setWaitingFor(event.target.value)} />
        <ErrorNote error={setStatus.error} />
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "discard"} title={t("maintenance.issues.discardTitle", { title: issue.title })} confirmLabel={t("maintenance.issues.action.DISCARDED")} cancelLabel={t("common.cancel")} pending={setStatus.isPending} onCancel={close} onConfirm={() => change("DISCARDED")}>
        <p>{t("maintenance.issues.discardBody")}</p>
        <ErrorNote error={setStatus.error} />
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === "remove"}
        title={t("maintenance.issues.removeTitle", { title: issue.title })}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => remove.mutate(target, { onSuccess: onRemoved })}
      >
        <p>{t("maintenance.issues.removeBody")}</p>
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </>
  );
}

/** Ficha de una incidencia (`/issues/{issueId}`, RF-MAN-34 a 38). */
export function IssueDetailPage({ household, issueId, onRemoved }: { household: HouseholdView; issueId: string; onRemoved(): void }) {
  const t = useTranslations();
  const issue = useIssue(household.id, issueId);
  return (
    <ChildPage household={household} parent="issues" testId="issue-page">
      <Loaded query={issue} notFound={t("maintenance.issues.missing")}>
        {(data) => <IssueDetail key={data.id} household={household} issue={data} onRemoved={onRemoved} />}
      </Loaded>
    </ChildPage>
  );
}
