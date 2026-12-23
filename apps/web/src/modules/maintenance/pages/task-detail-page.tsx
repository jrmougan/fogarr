import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { usePauseTask, useRemoveTask, useRescheduleTask, useResumeTask, useTask, useCreateTemplate } from "@fogarr/module-maintenance/client/use-tasks";
import type { Task } from "@fogarr/module-maintenance/domain/types";
import { ActivityTimeline, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, TextField } from "@/ui";
import { InterventionRow } from "../components/intervention-row";
import { ChildPage } from "../components/page";
import { actionLinkClass, Badge, ContactLine, DataRow, ErrorNote, linkClass, Loaded, mayDo, useFormat, useMemberName } from "../components/shared";
import { AddSuppliesButton } from "../components/supplies";
import { TaskDueText } from "../components/task-row";
import { useRecurrenceText, useTaskAssigneeText } from "../components/task-text";
import { useTaskActions } from "../components/use-task-actions";

/** Posponer o reanudar: los dos piden la fecha en la que toca. */
function DateDialog({ kind, task, today, pending, error, onConfirm, onCancel }: { kind: "reschedule" | "resume"; task: Task; today: PlainDate; pending: boolean; error: unknown; onConfirm(dueDate: string): void; onCancel(): void }) {
  const t = useTranslations();
  const [value, setValue] = useState(kind === "reschedule" ? (task.nextDueDate ?? today) : today);
  return (
    <ConfirmDialog
      open
      title={t(`maintenance.${kind}.title`, { title: task.title })}
      confirmLabel={t(`maintenance.${kind}.confirm`)}
      cancelLabel={t("common.cancel")}
      pending={pending}
      confirmDisabled={!isPlainDate(value)}
      onConfirm={() => onConfirm(value)}
      onCancel={onCancel}
    >
      <p>{t(`maintenance.${kind}.body`)}</p>
      <TextField label={t("maintenance.tasks.newDate")} type="date" value={value} required onChange={(event) => setValue(event.target.value)} />
      <ErrorNote error={error} />
    </ConfirmDialog>
  );
}

function TaskDetail({ household, task, onRemoved }: { household: HouseholdView; task: Task; onRemoved(): void }) {
  const t = useTranslations();
  const { date } = useFormat();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  const recurrenceText = useRecurrenceText();
  const assigneeText = useTaskAssigneeText(memberName);
  const run = useTaskActions(household, today);
  const reschedule = useRescheduleTask();
  const pause = usePauseTask();
  const resume = useResumeTask();
  const remove = useRemoveTask();
  const saveTemplate = useCreateTemplate();
  const [dialog, setDialog] = useState<"reschedule" | "resume" | "remove" | null>(null);
  const target = { householdId: household.id, taskId: task.id };
  const canUpdate = mayDo(household, "maintenance.task.update");
  const active = task.status === "ACTIVE";
  const close = () => {
    setDialog(null);
    reschedule.reset();
    resume.reset();
    remove.reset();
  };

  return (
    <>
      <header className="flex flex-col gap-1">
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold break-words">
          {task.title}
          {task.priority === "HIGH" ? <Badge tone="danger">{t("maintenance.tasks.highPriority")}</Badge> : null}
        </h1>
        <TaskDueText task={task} today={today} />
      </header>
      {run.feedback}
      <div className="flex flex-wrap gap-2">
        {active && task.canComplete && household.status !== "ARCHIVED" ? (
          <>
            <Button onClick={() => run.completeWithDetails(task)} disabled={run.busy} data-testid="task-complete">
              {t("maintenance.complete.action")}
            </Button>
            <Button variant="secondary" onClick={() => run.skip(task)} disabled={run.busy} data-testid="task-skip">
              {t("maintenance.skip.action")}
            </Button>
          </>
        ) : null}
        {active && canUpdate ? (
          <>
            <Button variant="secondary" onClick={() => setDialog("reschedule")} data-testid="task-reschedule">
              {t("maintenance.reschedule.action")}
            </Button>
            <Button variant="secondary" onClick={() => pause.mutate(target)} disabled={pause.isPending} data-testid="task-pause">
              {t("maintenance.pause.action")}
            </Button>
          </>
        ) : null}
        {task.status === "PAUSED" && canUpdate ? (
          <Button onClick={() => setDialog("resume")} data-testid="task-resume">
            {t("maintenance.resume.action")}
          </Button>
        ) : null}
      </div>
      <ErrorNote error={pause.error} />
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("maintenance.common.asset")}>
            {task.assetId && task.assetName ? (
              <Link to="/h/$householdId/maintenance/assets/$assetId" params={{ householdId: household.id, assetId: task.assetId }} className={linkClass}>
                {task.assetName}
              </Link>
            ) : null}
          </DataRow>
          <DataRow label={t("maintenance.common.room")}>{task.roomName}</DataRow>
          <DataRow label={t("maintenance.common.property")}>{task.propertyName}</DataRow>
          <DataRow label={t("maintenance.tasks.recurrence")}>{recurrenceText(task.recurrence)}</DataRow>
          <DataRow label={t("maintenance.form.assignee")}>{assigneeText(task)}</DataRow>
          <DataRow label={t("maintenance.form.minutes")}>{task.estimatedMinutes ? t("maintenance.tasks.minutes", { minutes: task.estimatedMinutes }) : null}</DataRow>
          <DataRow label={t("maintenance.form.professional")}>{task.requiresProfessional ? t("maintenance.common.yes") : null}</DataRow>
          <DataRow label={t("maintenance.work.contact")}>{task.contact ? <ContactLine household={household} contact={task.contact} /> : null}</DataRow>
          <DataRow label={t("maintenance.form.instructions")}>{task.description}</DataRow>
        </dl>
      </Card>
      {task.checklist.length > 0 ? (
        <Card>
          <h2 className="font-semibold">{t("maintenance.tasks.steps")}</h2>
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
            {task.checklist.map((step) => (
              <li key={step.id}>{step.text}</li>
            ))}
          </ol>
        </Card>
      ) : null}
      {task.supplies.length > 0 ? (
        <Card>
          <h2 className="font-semibold">{t("maintenance.supplies.title")}</h2>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {task.supplies.map((supply) => (
              <li key={supply}>{supply}</li>
            ))}
          </ul>
          <AddSuppliesButton household={household} task={task} />
        </Card>
      ) : null}
      {task.upcomingDates.length > 1 ? (
        <Card>
          <h2 className="font-semibold">{t("maintenance.tasks.upcoming")}</h2>
          <ol className="flex flex-col gap-1 text-sm" data-testid="task-upcoming">
            {task.upcomingDates.map((day) => (
              <li key={day}>
                <time dateTime={day}>{date(day)}</time>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("maintenance.tasks.lastTimes")}</h2>
        {task.recentInterventions.length === 0 ? (
          <p className="text-sm text-muted">{t("maintenance.tasks.neverDone")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {task.recentInterventions.map((intervention) => (
              <InterventionRow key={intervention.id} householdId={household.id} intervention={intervention} memberName={memberName} showAsset={false} />
            ))}
          </ul>
        )}
      </section>
      <ActivityTimeline household={household} entity={{ moduleId: "maintenance", entityType: "task", entityId: task.id }} />
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {canUpdate ? (
          <Link to="/h/$householdId/maintenance/tasks/$taskId/edit" params={{ householdId: household.id, taskId: task.id }} className={actionLinkClass}>
            {t("maintenance.common.edit")}
          </Link>
        ) : null}
        {mayDo(household, "maintenance.template.manage") ? (
          <Button variant="secondary" disabled={saveTemplate.isPending || saveTemplate.isSuccess} onClick={() => saveTemplate.mutate({ householdId: household.id, fromTaskId: task.id })}>
            {t("maintenance.templates.saveAs")}
          </Button>
        ) : null}
        {mayDo(household, "maintenance.task.delete") ? (
          <Button variant="danger" onClick={() => setDialog("remove")} data-testid="task-remove">
            {t("maintenance.common.remove")}
          </Button>
        ) : null}
      </footer>
      <output className="text-sm">{saveTemplate.isSuccess ? t("maintenance.templates.saved") : null}</output>
      <ErrorNote error={saveTemplate.error} />
      {dialog === "reschedule" ? (
        <DateDialog kind="reschedule" task={task} today={today} pending={reschedule.isPending} error={reschedule.error} onCancel={close} onConfirm={(dueDate) => reschedule.mutate({ ...target, dueDate }, { onSuccess: close })} />
      ) : null}
      {dialog === "resume" ? <DateDialog kind="resume" task={task} today={today} pending={resume.isPending} error={resume.error} onCancel={close} onConfirm={(dueDate) => resume.mutate({ ...target, dueDate }, { onSuccess: close })} /> : null}
      <ConfirmDialog
        open={dialog === "remove"}
        title={t("maintenance.tasks.removeTitle", { title: task.title })}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => remove.mutate(target, { onSuccess: onRemoved })}
      >
        <p>{t("maintenance.tasks.removeBody")}</p>
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </>
  );
}

/** Ficha de una tarea (`/tasks/{taskId}`): completar, saltar, posponer, pausar y sus últimas veces. */
export function TaskDetailPage({ household, taskId, onRemoved }: { household: HouseholdView; taskId: string; onRemoved(): void }) {
  const t = useTranslations();
  const task = useTask(household.id, taskId);
  return (
    <ChildPage household={household} parent="tasks" testId="task-page">
      <Loaded query={task} notFound={t("maintenance.tasks.missing")}>
        {(data) => <TaskDetail household={household} task={data} onRemoved={onRemoved} />}
      </Loaded>
    </ChildPage>
  );
}
