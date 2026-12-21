import type { PlainDate } from "@fogarr/core/lib/dates";
import type { ReminderCreateInput } from "@fogarr/core/contract";
import type { ChorePreset } from "@fogarr/module-maintenance/domain/chores";
import type { CreateChoreInput, UpdateChoreInput } from "@fogarr/module-maintenance/contract";
import { draftToCreateInput, draftToUpdateInput, newReminderDraft, type ReminderDraft } from "@/core/components";

// Una tarea del hogar es una rutina del núcleo (RF-MAN-61): el mismo borrador que un recordatorio,
// con otros valores de partida y siempre repetida.

/** Si nadie la hace antes de la siguiente, se omite sola; y no llena la agenda (RF-MAN-63 b y RF-MAN-64 a). */
export const newChoreDraft = (today: PlainDate): ReminderDraft => ({ ...newReminderDraft(today), unit: "WEEK", leadTimes: [], missedPolicy: "SKIP", showInCalendar: false });

/** Una idea solo rellena el formulario: conserva lo que ya se haya elegido sobre quién y cuándo. */
export function applyPreset(draft: ReminderDraft, preset: ChorePreset, title: string): ReminderDraft {
  const { unit, every, anchor, weekdays } = preset.recurrence;
  return { ...draft, title, unit, every: String(every), anchor, weekdays: [...(weekdays ?? [])] };
}

export function choreCreateInput(draft: ReminderDraft, timeZone: string): CreateChoreInput | null {
  const { recurrence, overdueNotifyMinutes: _overdue, assigneeMemberIds, ...input }: ReminderCreateInput = draftToCreateInput(draft, timeZone);
  if (!recurrence) return null;
  // Las dos opciones van siempre: el valor de partida del servidor no es el de un recordatorio.
  return { ...input, recurrence, ...(assigneeMemberIds ? { assigneeMemberIds: [...assigneeMemberIds] } : {}), missedPolicy: draft.missedPolicy, showInCalendar: draft.showInCalendar };
}

/** Solo lo que cambia: reenviar la fecha o la repetición reiniciaría la serie. */
export function choreUpdateInput(draft: ReminderDraft, original: ReminderDraft, timeZone: string): UpdateChoreInput {
  const { recurrence, overdueNotifyMinutes: _overdue, missedPolicy: _missed, ...changes } = draftToUpdateInput(draft, original, timeZone);
  return { ...changes, ...(recurrence ? { recurrence } : {}), ...(draft.missedPolicy === original.missedPolicy ? {} : { missedPolicy: draft.missedPolicy }) };
}
