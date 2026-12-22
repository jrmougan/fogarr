import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { CareTask } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { useAssignmentText, useRoutineText } from "./care-text";
import { Badge, useEnumLabel } from "./shared";

/** Una rutina: qué, cuándo y quién. Su ficha la edita quien puede; los demás la consultan. */
export function CareTaskRow({ household, task }: { household: HouseholdView; task: CareTask }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const routine = useRoutineText();
  const assignment = useAssignmentText(household);
  return (
    <li className="flex flex-col gap-0.5 rounded-card border border-border bg-surface p-3" data-testid="care-task" data-task={task.title}>
      <Link to="/h/$householdId/pets/care/$careTaskId" params={{ householdId: household.id, careTaskId: task.id }} className="inline-flex min-h-11 items-center text-sm font-medium break-words hover:underline">
        {task.title} · {task.petName ?? t("pets.care.allPets")}
      </Link>
      <p className="text-sm text-muted">{routine(task)}</p>
      <p className="text-sm text-muted" data-testid="care-task-who">
        {assignment(task)}
      </p>
      <p className="flex flex-wrap gap-2">
        {task.title === label("careTaskKind", task.kind) ? null : <Badge>{label("careTaskKind", task.kind)}</Badge>}
        {task.showInCalendar ? <Badge>{t("pets.care.inCalendar")}</Badge> : null}
        {task.isActive ? null : <Badge>{t("pets.care.inactive")}</Badge>}
      </p>
    </li>
  );
}
