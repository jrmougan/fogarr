import { useTranslations } from "use-intl";
import { careAssigneesOn } from "@fogarr/module-pets/client/care-week";
import type { TodayLog } from "@fogarr/module-pets/client/care-marks";
import type { CareTask, Medication } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { toPlainDate } from "@fogarr/core/lib/dates";
import { useFormat, useMemberName } from "./shared";

// Cómo se dicen con palabras una marca, una pauta de medicación y una rutina.

export interface LoggedRow {
  isDose: boolean;
  status: string;
  log: TodayLog;
}

/** «Dada por Ana a las 20:10»; con `already`, «Ya la dio Ana a las 20:10» (RF-MAS-42 b). */
export function useLogText(household: HouseholdView): (row: LoggedRow, already?: boolean) => string {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { time, dateTime } = useFormat(household);
  const memberName = useMemberName(household.id);
  return ({ isDose, status, log }, already = false) => {
    const what = isDose ? (status === "SKIPPED" ? "doseSkipped" : "doseGiven") : status === "SKIPPED" ? "careSkipped" : "careDone";
    const { loggedByMemberId: memberId, loggedAt } = log;
    // De otro día, la hora sola engañaría.
    const when = toPlainDate(new Date(loggedAt), household.timezone) === today ? t("pets.today.at", { time: time(loggedAt) }) : t("pets.today.onDay", { dateTime: dateTime(loggedAt) });
    return t(`pets.today.${already ? "already" : "log"}.${what}`, { who: memberId === null ? "none" : memberId === household.member.id ? "self" : "other", name: memberId === null ? "" : memberName(memberId), when });
  };
}

/** «Cada día a las 08:00 y 20:00», «Cada 10 horas»… */
export function useScheduleText(): (medication: Pick<Medication, "schedule" | "timesOfDay" | "intervalHours" | "intervalDays">) => string {
  const t = useTranslations();
  return ({ schedule, timesOfDay, intervalHours, intervalDays }) => {
    if (schedule === "DAILY_TIMES") return t("pets.medications.schedule.daily", { times: timesOfDay.join(", ") });
    if (schedule === "EVERY_N_HOURS" && intervalHours !== null) return t("pets.medications.schedule.hours", { count: intervalHours });
    if (schedule === "EVERY_N_DAYS" && intervalDays !== null) return t("pets.medications.schedule.days", { count: intervalDays });
    return t(schedule === "AS_NEEDED" ? "pets.medicationSchedule.AS_NEEDED" : "pets.common.other");
  };
}

/** «Todos los días a las 08:00», «Lunes, Jueves a las 20:00». */
export function useRoutineText(): (task: Pick<CareTask, "daysOfWeek" | "timesOfDay">) => string {
  const t = useTranslations();
  return ({ daysOfWeek, timesOfDay }) => {
    const days = [...daysOfWeek].sort((a, b) => a - b);
    const key = days.join("");
    const text = key === "1234567" ? t("pets.care.days.all") : key === "12345" ? t("pets.care.days.weekdays") : key === "67" ? t("pets.care.days.weekend") : days.map((day) => t(`core.reminders.form.weekday.${day}`)).join(", ");
    return t("pets.care.when", { days: text, times: timesOfDay.join(", ") });
  };
}

/** Quién hace una rutina: «Ana y Bea», «Por turnos (Ana, Bea). Hoy, Ana» o «Cualquiera». */
export function useAssignmentText(household: HouseholdView): (task: CareTask) => string {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  return (task) => {
    if (task.assignment === "ROTATION" && task.rotation) {
      const current = careAssigneesOn(task, today)[0];
      const names = task.rotation.memberIds.map(memberName).join(", ");
      return current ? t("pets.care.turns", { names, current: memberName(current) }) : t("pets.care.turnsOf", { names });
    }
    return task.assigneeMemberIds.length > 0 ? task.assigneeMemberIds.map(memberName).join(", ") : t("pets.careAssignment.ANYONE");
  };
}
