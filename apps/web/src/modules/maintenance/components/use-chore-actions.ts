import { useInvalidateMaintenance } from "@fogarr/module-maintenance/client/use-invalidate";
import { useReminderActions, type ReminderActions } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { mayDo } from "./shared";

/**
 * Marcar y omitir una tarea del hogar: los mismos botones que un recordatorio (RF-MAN-63). Esas
 * escrituras del núcleo no refrescan lo que lee el módulo: se hace aquí.
 */
export function useChoreActions(household: HouseholdView): { run: ReminderActions; canComplete: boolean; writable: boolean } {
  const invalidate = useInvalidateMaintenance();
  const refresh = () => void invalidate();
  const run = useReminderActions(household, refresh, refresh);
  // Además, el servidor dice en cada una si este miembro puede marcarla (`reminder.canComplete`).
  return { run, canComplete: mayDo(household, "maintenance.task.complete"), writable: household.status !== "ARCHIVED" };
}
