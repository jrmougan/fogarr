import type { EntityResolver } from "@/core/kernel";
import { pendingOfType } from "@/core/reminders";
import { CHORE_TYPE } from "./chores.service";

/** Tareas del hogar: existen mientras tienen una vez pendiente (RF-MAN-61). */
export const resolveChores: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.task.read")) return [];
  return (await pendingOfType(ctx.db, CHORE_TYPE, ids)).flatMap((record) => (record.ref && record.title ? [{ id: record.ref.entityId, title: record.title }] : []));
};
