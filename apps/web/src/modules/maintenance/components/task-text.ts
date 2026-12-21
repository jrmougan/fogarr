import { useFormatter, useTranslations } from "use-intl";
import { MAINTENANCE_RECURRENCE_UNITS, type TaskSummary } from "@fogarr/module-maintenance/domain/types";

const KNOWN_UNITS: readonly string[] = MAINTENANCE_RECURRENCE_UNITS;

/** «Cada 3 meses, desde que se hace»; sin repetición, «Una sola vez». */
export function useRecurrenceText(): (recurrence: TaskSummary["recurrence"]) => string {
  const t = useTranslations();
  return (recurrence) => {
    if (!recurrence) return t("maintenance.tasks.once");
    const rule = KNOWN_UNITS.includes(recurrence.unit) ? t(`core.reminders.rule.${recurrence.unit}`, { every: recurrence.every }) : t("core.reminders.rule.unknown");
    return recurrence.anchor === "COMPLETION" ? `${rule}, ${t("core.reminders.rule.fromCompletion")}` : rule;
  };
}

/** «Le toca a Ana · después, Bea», «Asignado a …» o «De todos» (RF-MAN-29 y RF-MAN-30 d). */
export function useTaskAssigneeText(memberName: (memberId: string) => string): (task: Pick<TaskSummary, "assigneeMode" | "assigneeMemberIds" | "nextAssigneeMemberId">) => string {
  const t = useTranslations();
  const format = useFormatter();
  return ({ assigneeMode, assigneeMemberIds, nextAssigneeMemberId: next }) => {
    if (assigneeMode === "ROTATION") {
      const current = assigneeMemberIds[0];
      if (!current) return t("core.reminders.turn.nobody");
      return next && next !== current ? t("core.reminders.turn.withNext", { name: memberName(current), next: memberName(next) }) : t("core.reminders.turn.current", { name: memberName(current) });
    }
    return assigneeMemberIds.length > 0 ? t("core.reminders.assignedTo", { names: format.list(assigneeMemberIds.map(memberName)) }) : t("core.reminders.everyone");
  };
}

/** Etiqueta de un valor de un enumerado abierto: uno que esta web no conoce se enseña como «Otro». */
export function useEnumLabel(): (zone: string, value: string, known: readonly string[]) => string {
  const t = useTranslations();
  return (zone, value, known) => known.includes(value) ? t(`maintenance.${zone}.${value}`) : t("maintenance.common.other");
}
