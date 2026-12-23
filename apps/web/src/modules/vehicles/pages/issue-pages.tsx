import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { isResolvedDate } from "@fogarr/module-vehicles/client/use-issue-form";
import { useIssue, useIssues, useRemoveIssue, useUpdateIssue } from "@fogarr/module-vehicles/client/use-issues";
import { isOpenIssue } from "@fogarr/module-vehicles/domain/enums";
import type { Issue, VehicleDetail, VehicleIssueStatus } from "@fogarr/module-vehicles/domain/types";
import { ActivityTimeline, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { DateField } from "../components/fields";
import { LinkedFiles } from "../components/files";
import { IssueForm } from "../components/issue-form";
import { IssueBadges, IssueRow } from "../components/issue-row";
import { keepNotice, SavedWarnings, useSavedNotice, type Notice } from "../components/saved-notice";
import { DataRow, EmptyState, ErrorNote, linkClass, Loaded, mayWrite, PagedList, useCurrency, useFormat } from "../components/shared";
import { VehicleScreen, Writable } from "../components/vehicle-screen";

/** Averías de un vehículo (RF-VEH-18): primero las que siguen sin resolver. */
export function IssuesPage({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const issues = useIssues(household.id, vehicleId);
  const items = (issues.data?.pages ?? []).flatMap((page) => page.items);
  const open = items.filter((issue) => isOpenIssue(issue.status));
  const closed = items.filter((issue) => !isOpenIssue(issue.status));
  return (
    <VehicleScreen
      household={household}
      vehicleId={vehicleId}
      tab="summary"
      title={t("vehicles.issues.title")}
      testId="issues-page"
      action={(vehicle) =>
        mayWrite(household, vehicle, "vehicles.log.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/vehicles/$vehicleId/issues/new" params={{ householdId: household.id, vehicleId }} data-testid="issue-new">
              {t("vehicles.issues.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      {() => (
        <PagedList query={issues} isEmpty={items.length === 0} empty={<EmptyState text={t("vehicles.issues.empty")} testId="issues-empty" />}>
          {open.length > 0 ? (
            <ul className="flex flex-col gap-2" data-testid="issues-open">
              {open.map((issue) => (
                <IssueRow key={issue.id} householdId={household.id} issue={issue} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{t("vehicles.issues.noneOpen")}</p>
          )}
          {closed.length > 0 ? (
            <section className="flex flex-col gap-2" data-testid="issues-closed">
              <h2 className="text-base font-semibold">{t("vehicles.issues.closed")}</h2>
              <ul className="flex flex-col gap-2">
                {closed.map((issue) => (
                  <IssueRow key={issue.id} householdId={household.id} issue={issue} />
                ))}
              </ul>
            </section>
          ) : null}
        </PagedList>
      )}
    </VehicleScreen>
  );
}

export function IssueNewPage({ household, vehicleId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; onSaved(issueId: string): void; onCancel(): void }) {
  const t = useTranslations();
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="summary" title={t("vehicles.issues.new")} testId="issue-new-page">
      {(vehicle) => (
        <Writable household={household} vehicle={vehicle} permission="vehicles.log.create">
          <IssueForm
            household={household}
            vehicle={vehicle}
            onSaved={(saved) => {
              keepNotice({ ...saved, cost: null });
              onSaved(saved.id);
            }}
            onCancel={onCancel}
          />
        </Writable>
      )}
    </VehicleScreen>
  );
}

/** Cambios de estado: siempre el que se quiere, nunca una alternancia. */
function StatusActions({ household, vehicle, issue }: { household: HouseholdView; vehicle: VehicleDetail; issue: Issue }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const update = useUpdateIssue();
  const [dialog, setDialog] = useState<"resolve" | "dismiss" | null>(null);
  const [resolvedDate, setResolvedDate] = useState<string>(today);
  const close = () => {
    setDialog(null);
    update.reset();
  };
  const change = (status: VehicleIssueStatus, extra: { resolvedDate?: string } = {}) => update.mutate({ householdId: household.id, vehicleId: vehicle.id, issueId: issue.id, status, ...extra }, { onSuccess: () => setDialog(null) });
  return (
    <>
      {isOpenIssue(issue.status) ? (
        <>
          {issue.status === "OPEN" ? (
            <Button variant="secondary" disabled={update.isPending} onClick={() => change("IN_PROGRESS")} data-testid="issue-to-IN_PROGRESS">
              {t("vehicles.issues.action.IN_PROGRESS")}
            </Button>
          ) : null}
          <Button variant="secondary" disabled={update.isPending} onClick={() => setDialog("resolve")} data-testid="issue-to-RESOLVED">
            {t("vehicles.issues.action.RESOLVED")}
          </Button>
          <Button variant="secondary" disabled={update.isPending} onClick={() => setDialog("dismiss")} data-testid="issue-to-DISMISSED">
            {t("vehicles.issues.action.DISMISSED")}
          </Button>
        </>
      ) : (
        <Button variant="secondary" disabled={update.isPending} onClick={() => change("OPEN")} data-testid="issue-to-OPEN">
          {t("vehicles.issues.action.REOPEN")}
        </Button>
      )}
      {dialog === null ? <ErrorNote error={update.error} /> : null}
      <ConfirmDialog
        open={dialog === "resolve"}
        title={t("vehicles.issues.resolveTitle")}
        confirmLabel={t("vehicles.issues.action.RESOLVED")}
        cancelLabel={t("common.cancel")}
        pending={update.isPending}
        confirmDisabled={!isResolvedDate(resolvedDate, issue.occurredDate, today)}
        onConfirm={() => change("RESOLVED", { resolvedDate })}
        onCancel={close}
      >
        <p>{t("vehicles.issues.resolveBody")}</p>
        <DateField label={t("vehicles.issues.field.resolvedDate")} value={resolvedDate} min={issue.occurredDate} max={today} required onChange={setResolvedDate} />
        <ErrorNote error={update.error} />
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "dismiss"} title={t("vehicles.issues.dismissTitle", { title: issue.title })} confirmLabel={t("vehicles.issues.action.DISMISSED")} cancelLabel={t("common.cancel")} pending={update.isPending} onConfirm={() => change("DISMISSED")} onCancel={close}>
        <p>{t("vehicles.issues.dismissBody")}</p>
        <ErrorNote error={update.error} />
      </ConfirmDialog>
    </>
  );
}

function IssueView({ household, vehicle, issue, notice, onEdit, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; issue: Issue; notice: Notice | undefined; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const currency = useCurrency(household.id);
  const { date, day, km, money } = useFormat();
  const update = useUpdateIssue();
  const remove = useRemoveIssue();
  const target = { householdId: household.id, vehicleId: vehicle.id, issueId: issue.id };
  const own = mayWrite(household, vehicle, "vehicles.log.manageOwn");
  const writable = issue.canUpdate && own;
  const canRepair = isOpenIssue(issue.status) && mayWrite(household, vehicle, "vehicles.record.create");
  return (
    <>
      <header className="flex flex-col gap-2">
        <h1 className="text-xl font-bold break-words">{issue.title}</h1>
        <IssueBadges issue={issue} />
      </header>
      <SavedWarnings notice={notice} />
      {issue.severity === "IMMOBILIZED" && isOpenIssue(issue.status) ? (
        <p role="note" className="rounded-card border border-danger p-3 text-sm font-semibold text-danger">
          {t("vehicles.issues.cannotDrive")}
        </p>
      ) : null}
      {canRepair || writable ? (
        <div className="flex flex-wrap gap-2" data-testid="issue-actions">
          {canRepair ? (
            <Button asChild>
              <Link to="/h/$householdId/vehicles/$vehicleId/service-records/new" params={{ householdId: household.id, vehicleId: vehicle.id }} search={{ issue: issue.id }} data-testid="issue-repair">
                {t("vehicles.issues.repair")}
              </Link>
            </Button>
          ) : null}
          {writable ? <StatusActions household={household} vehicle={vehicle} issue={issue} /> : null}
        </div>
      ) : null}
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("vehicles.issues.field.occurredDate")}>{day(issue.occurredDate)}</DataRow>
          <DataRow label={t("vehicles.common.km")}>{issue.odometerKm === null ? null : km(issue.odometerKm)}</DataRow>
          <DataRow label={t("vehicles.issues.field.resolvedDate")}>{issue.resolvedDate ? day(issue.resolvedDate) : null}</DataRow>
          <DataRow label={t("vehicles.issues.field.description")}>{issue.description}</DataRow>
        </dl>
      </Card>
      {issue.repairs.length > 0 ? (
        <Card title={t("vehicles.issues.repairs")}>
          <ul className="flex flex-col gap-2" data-testid="issue-repairs">
            {issue.repairs.map((repair) => (
              <li key={repair.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="min-w-0 break-words">
                  <Link to="/h/$householdId/vehicles/$vehicleId/service-records/$serviceRecordId" params={{ householdId: household.id, vehicleId: vehicle.id, serviceRecordId: repair.id }} className={linkClass}>
                    {repair.title}
                  </Link>{" "}
                  · {date(repair.serviceDate)}
                </span>
                {repair.amountCents !== null && currency ? <span className="tabular-nums">{money(repair.amountCents, currency)}</span> : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("vehicles.issues.photos")}</h2>
        <LinkedFiles household={household} entity={{ refModule: "vehicles", refType: "issue", refId: issue.id }} fileRole="photo" accept="image" label={t("vehicles.files.addPhoto")} writable={writable} onAdd={(photoAttachmentIds) => update.mutateAsync({ ...target, photoAttachmentIds })} />
        <ErrorNote error={update.error} />
      </section>
      <ActivityTimeline household={household} entity={{ moduleId: "vehicles", entityType: "issue", entityId: issue.id }} />
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Button variant="secondary" onClick={onEdit} data-testid="issue-edit">
            {t("vehicles.common.edit")}
          </Button>
        ) : null}
        {issue.canDelete && own ? (
          <RemoveRecord title={t("vehicles.issues.removeTitle", { title: issue.title })} description={t("vehicles.issues.removeBody")} pending={remove.isPending} error={remove.error} onRemove={() => remove.mutate(target, { onSuccess: onRemoved })} />
        ) : null}
      </div>
    </>
  );
}

/** Ficha de una avería: estado, reparaciones, fotos y edición (RF-VEH-18 y RF-VEH-19). */
export function IssuePage({ household, vehicleId, issueId, editing, onEditing, onRemoved }: { household: HouseholdView; vehicleId: string; issueId: string; editing: boolean; onEditing(editing: boolean): void; onRemoved(): void }) {
  const t = useTranslations();
  const issue = useIssue(household.id, vehicleId, issueId);
  const [notice, showNotice] = useSavedNotice(issueId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="summary" testId="issue-page" {...(editing && issue.data?.canUpdate !== false ? { title: t("vehicles.issues.edit") } : {})}>
      {(vehicle) => (
        <Loaded query={issue} notFound={t("vehicles.issues.missing")}>
          {(data) =>
            editing && data.canUpdate ? (
              <Writable household={household} vehicle={vehicle} permission="vehicles.log.manageOwn">
                <IssueForm
                  key={data.id}
                  household={household}
                  vehicle={vehicle}
                  issue={data}
                  onCancel={() => onEditing(false)}
                  onSaved={(saved) => {
                    showNotice({ ...saved, cost: null });
                    onEditing(false);
                  }}
                />
              </Writable>
            ) : (
              <IssueView household={household} vehicle={vehicle} issue={data} notice={notice} onEdit={() => onEditing(true)} onRemoved={onRemoved} />
            )
          }
        </Loaded>
      )}
    </VehicleScreen>
  );
}
