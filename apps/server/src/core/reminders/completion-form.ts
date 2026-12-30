import type { EntityDef, ReminderFormDef } from "@fogarr/core/kernel";
import type { HouseholdContext } from "@/core/kernel";
import { remindersConfig } from "./config";
import type { ReminderRecord } from "./store";

// Recordatorios que se cierran guardando un registro de su módulo (RF-NUC-175). Lo declara el descriptor
// (`EntityDef.reminderForms`); el núcleo no sabe de qué registro se trata.

type Target = Pick<ReminderRecord, "kind" | "ref">;

function entityOf(ref: Target["ref"]): EntityDef | undefined {
  if (ref === null || ref.moduleId === "core") return undefined;
  return remindersConfig().descriptors?.find((descriptor) => descriptor.id === ref.moduleId)?.entities.find((candidate) => candidate.type === ref.entityType);
}

export const completionFormOf = ({ kind, ref }: Target): ReminderFormDef | undefined => entityOf(ref)?.reminderForms?.find((form) => form.kind === kind);

export const isSkippable = ({ kind, ref }: Target): boolean => !entityOf(ref)?.unskippableReminders?.includes(kind);

/** Dónde se registra, o `null` si quien pregunta no puede hacerlo. */
export function completionPathOf(ctx: HouseholdContext, form: ReminderFormDef, { ref }: Target): string | null {
  return ref !== null && ctx.can(form.permission) ? `/h/${ctx.householdId}${form.href(ref.entityId)}` : null;
}
