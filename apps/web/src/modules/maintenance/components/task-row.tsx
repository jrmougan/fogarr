import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { isOverdue } from "@fogarr/module-maintenance/domain/schedule";
import type { TaskSummary } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { Badge, useFormat } from "./shared";
import { useRecurrenceText, useTaskAssigneeText } from "./task-text";
import type { TaskActions } from "./use-task-actions";

/** Cuándo toca, con «Vencida» y «Hoy» escritos, no solo en color. */
export function TaskDueText({ task, today }: { task: Pick<TaskSummary, "status" | "nextDueDate" | "lastCompletedOn">; today: PlainDate }) {
  const t = useTranslations();
  const { day, date } = useFormat();
  if (task.status === "PAUSED") return <p className="text-sm text-muted">{t("maintenance.taskStatus.PAUSED")}</p>;
  if (!task.nextDueDate) return <p className="text-sm text-muted">{task.lastCompletedOn ? t("maintenance.tasks.doneOn", { date: date(task.lastCompletedOn) }) : t("maintenance.taskStatus.DONE")}</p>;
  const overdue = isOverdue(task.nextDueDate, today);
  return (
    <p className={overdue ? "text-sm text-danger" : "text-sm text-muted"}>
      {overdue ? <span className="font-semibold">{t("maintenance.tasks.overdue")} · </span> : null}
      {task.nextDueDate === today ? <span className="font-semibold">{t("maintenance.tasks.today")} · </span> : null}
      <time dateTime={task.nextDueDate}>{day(task.nextDueDate)}</time>
    </p>
  );
}

/** ¿De prioridad alta y vencida? Es lo que se destaca (RF-MAN-27 a). */
export const isUrgent = (task: Pick<TaskSummary, "priority" | "nextDueDate">, today: PlainDate): boolean => task.priority === "HIGH" && task.nextDueDate !== null && isOverdue(task.nextDueDate, today);

/** «Prioridad alta» o, si además ha vencido, «Urgente y vencida». */
export function PriorityBadge({ task, today }: { task: Pick<TaskSummary, "priority" | "nextDueDate">; today: PlainDate }) {
  const t = useTranslations();
  if (task.priority !== "HIGH") return null;
  return <Badge tone="danger">{t(isUrgent(task, today) ? "maintenance.tasks.urgentOverdue" : "maintenance.tasks.highPriority")}</Badge>;
}

/** Fila de una tarea (RF-MAN-26): se completa desde ella, o abre la hoja si hay algo que apuntar. */
export function TaskRow({
  household,
  task,
  today,
  showProperty,
  memberName,
  run,
}: {
  household: HouseholdView;
  task: TaskSummary;
  today: PlainDate;
  /** Con varias viviendas, el nombre de la suya. */
  showProperty: boolean;
  memberName(memberId: string): string;
  run: TaskActions;
}) {
  const t = useTranslations();
  const { duration } = useFormat();
  const recurrenceText = useRecurrenceText();
  const assigneeText = useTaskAssigneeText(memberName);
  const place = [task.assetName, task.roomName, showProperty ? task.propertyName : null].filter(Boolean).join(" · ");
  const markable = task.canComplete && task.status === "ACTIVE" && household.status !== "ARCHIVED";
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface p-3" data-task={task.title} data-testid="task-item">
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          <Link to="/h/$householdId/maintenance/tasks/$taskId" params={{ householdId: household.id, taskId: task.id }} className="min-w-0 break-words hover:underline">
            {task.title}
          </Link>
          <PriorityBadge task={task} today={today} />
        </p>
        <TaskDueText task={task} today={today} />
        {place ? <p className="text-sm break-words text-muted">{place}</p> : null}
        <p className="text-sm text-muted">
          {[recurrenceText(task.recurrence), assigneeText(task), ...(task.estimatedMinutes ? [duration(task.estimatedMinutes)] : [])].join(" · ")}
        </p>
      </div>
      {markable ? (
        <Button variant="secondary" onClick={() => run.complete(task)} disabled={run.busy} aria-label={t("maintenance.complete.actionOf", { title: task.title })} data-testid="task-done">
          <Icon name="Check" />
          {t("maintenance.complete.action")}
        </Button>
      ) : null}
    </li>
  );
}
