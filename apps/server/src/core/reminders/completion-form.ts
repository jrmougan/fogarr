import type { ReminderFormDef } from "@fogarr/core/kernel";
import type { HouseholdContext } from "@/core/kernel";
import { remindersConfig } from "./config";
import type { ReminderRecord } from "./store";

// Recordatorios que se cierran guardando un registro de su módulo (RF-NUC-175). Lo declara el descriptor
// (`EntityDef.reminderForms`); el núcleo no sabe de qué registro se trata.

type Target = Pick<ReminderRecord, "kind" | "ref">;

export function completionFormOf({ kind, ref }: Target): ReminderFormDef | undefined {
  if (ref === null || ref.moduleId === "core") return undefined;
  const entity = remindersConfig().descriptors?.find((descriptor) => descriptor.id === ref.moduleId)?.entities.find((candidate) => candidate.type === ref.entityType);
  return entity?.reminderForms?.find((form) => form.kind === kind);
}

/** Dónde se registra, o `null` si quien pregunta no puede hacerlo. */
export function completionPathOf(ctx: HouseholdContext, form: ReminderFormDef, { ref }: Target): string | null {
  return ref !== null && ctx.can(form.permission) ? `/h/${ctx.householdId}${form.href(ref.entityId)}` : null;
}
