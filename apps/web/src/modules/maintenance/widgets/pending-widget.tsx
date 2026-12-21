import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { useTasks } from "@fogarr/module-maintenance/client/use-tasks";
import { OVERVIEW_BLOCK_SIZE } from "@fogarr/module-maintenance/domain/types";
import { useToday, WidgetError, WidgetLoading } from "@/core/components";
import { toHouseholdView, type HouseholdView, type WidgetProps } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { actionLinkClass, Badge } from "../components/shared";
import { TaskDueText } from "../components/task-row";
import { useTaskActions } from "../components/use-task-actions";

/** Tareas vencidas y de los próximos días que enseña el widget (apartado 8.7). */
const PENDING_DAYS = 7;

function PendingTasks({ household, title }: { household: HouseholdView; title: string }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const list = useTasks(household.id, { dueBefore: addToPlainDate(today, { days: PENDING_DAYS }) });
  const run = useTaskActions(household, today);
  if (list.isPending) return <WidgetLoading title={title} />;
  if (list.isError) return <WidgetError title={title} onRetry={() => void list.refetch()} />;
  const tasks = list.data.pages.flatMap((page) => page.items).slice(0, OVERVIEW_BLOCK_SIZE);
  return (
    <Card title={title}>
      {run.feedback}
      {tasks.length === 0 ? (
        <p className="text-sm text-muted">{t("maintenance.web.pendingEmpty")}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="widget-maintenance-pending">
          {tasks.map((task) => (
            <li key={task.id} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Link to="/h/$householdId/maintenance/tasks/$taskId" params={{ householdId: household.id, taskId: task.id }} className="text-sm font-medium break-words hover:underline">
                  {task.title}
                </Link>
                <TaskDueText task={task} today={today} />
                {task.priority === "HIGH" ? <Badge tone="danger">{t("maintenance.tasks.highPriority")}</Badge> : null}
              </div>
              {task.canComplete && household.status !== "ARCHIVED" ? (
                <Button variant="ghost" disabled={run.busy} onClick={() => run.complete(task)} aria-label={t("maintenance.complete.actionOf", { title: task.title })} title={t("maintenance.complete.action")}>
                  <Icon name="Check" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <Link to="/h/$householdId/maintenance" params={{ householdId: household.id }} className={actionLinkClass}>
        {t("maintenance.web.pendingOpen")}
      </Link>
    </Card>
  );
}

/** Widget «Mantenimiento pendiente» del panel (RF-MAN-50): vencidas y de los próximos 7 días. */
export function MaintenancePendingWidget({ householdId, title }: WidgetProps) {
  const household = useHousehold(householdId);
  if (household.isPending) return <WidgetLoading title={title} />;
  if (household.isError) return <WidgetError title={title} onRetry={() => void household.refetch()} />;
  return <PendingTasks household={toHouseholdView(household.data)} title={title} />;
}
